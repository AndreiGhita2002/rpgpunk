"""Load a character sheet from pasted JSON (the sheet drawer's import dialog).

The JSON is a sheet document in the shape of ``characters.blank_sheet()`` (or ``{"sheet": {...}}``,
as the PDF import endpoint returns it). Only the top-level keys present are replaced, so a partial
file works; nested objects are filled from the blank sheet's defaults. Unknown keys and wrong
types are errors, so a typo can't silently drop data.

The API records the import as one edit (source ``json``), undoable like a PDF import.
"""

from __future__ import annotations

import copy
from typing import Any

from . import characters as model

# Free-form values: taken as they are.
_FREE = {"extra"}
# Not taken from pasted JSON: the portrait is an uploaded file, not any URL someone pastes.
_SKIPPED = {"image"}


class JsonImportError(ValueError):
    pass


def _check(value: Any, template: Any, path: str) -> Any:
    """``value`` checked against the blank sheet's ``template`` and filled with its defaults."""
    where = path or "sheet"
    if path.split(".")[0] in _FREE:
        return copy.deepcopy(value)
    if isinstance(template, dict):
        if not isinstance(value, dict):
            raise JsonImportError(f"{where}: expected an object")
        unknown = sorted(set(value) - set(template))
        if unknown:
            raise JsonImportError(f"{where}: unknown keys {', '.join(unknown)}")
        out = copy.deepcopy(template)
        for k, v in value.items():
            out[k] = _check(v, template[k], f"{path}.{k}" if path else k)
        return out
    if isinstance(template, list):
        if not isinstance(value, list):
            raise JsonImportError(f"{where}: expected a list")
        if not template:  # people, leads, deck.programs: no fixed row shape
            return copy.deepcopy(value)
        rows = [_check(v, template[0], f"{path}.{i}") for i, v in enumerate(value)]
        # sections with a fixed number of rows on the paper sheet (gear, weapons, cyberware
        # slots, ...) keep at least that many
        return rows + copy.deepcopy(template[len(rows):])
    if isinstance(template, bool):
        if not isinstance(value, bool):
            raise JsonImportError(f"{where}: expected true/false")
        return value
    if isinstance(template, int):
        if isinstance(value, bool) or not isinstance(value, (int, float)) or int(value) != value:
            raise JsonImportError(f"{where}: expected a whole number, got {value!r}")
        return int(value)
    if isinstance(template, str):
        if value is None:
            return ""
        if not isinstance(value, (str, int, float)) or isinstance(value, bool):
            raise JsonImportError(f"{where}: expected text, got {value!r}")
        return str(value)
    return copy.deepcopy(value)


def normalise(doc: Any) -> dict:
    """The sheet keys of ``doc`` (protected ones dropped), checked and filled with defaults."""
    if isinstance(doc, dict) and isinstance(doc.get("sheet"), dict):
        doc = doc["sheet"]
    if not isinstance(doc, dict):
        raise JsonImportError("expected a JSON object (a character sheet)")
    blank = model.blank_sheet()
    blank["lifepath"] = [{"prompt": "", "answer": ""}]  # row shape; the blank has the book prompts
    given = {k: v for k, v in doc.items() if k not in model.PROTECTED_KEYS | _SKIPPED}
    out = _check(given, {k: v for k, v in blank.items() if k not in model.PROTECTED_KEYS}, "")
    for w in out.get("weapons") or []:
        model.fill_weapon(w)  # guess the attack skill, "2" -> "2d6"
    return {k: out[k] for k in given}


def changes_from_json(character: dict, doc: Any) -> list[dict]:
    """``[{"path", "value"}]`` that replace ``character``'s top-level keys found in ``doc``.

    HP / Humanity / Luck left at 0 are started from the stats, as after a PDF import.
    """
    sheet = normalise(doc)
    work = copy.deepcopy(character)
    work.update(copy.deepcopy(sheet))
    model.initialise_derived_fields(work)
    keys = list(sheet) + [k for k in ("hp_current", "humanity", "luck_current") if k not in sheet]
    return [{"path": k, "value": work[k]} for k in keys if character.get(k) != work[k]]
