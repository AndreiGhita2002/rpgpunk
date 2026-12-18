.PHONY: backend frontend dm player test build serve pull remote-backend

backend:            ## Flask + Socket.IO API on :5050 (debug, auto-reload)
	cd backend && uv run rpgpunk serve --debug

frontend:           ## Vite dev server on :5173, proxies /api and /socket.io to :5050
	cd frontend && npm run dev

dm:                 ## create a DM account and print its token
	cd backend && uv run rpgpunk create-user --dm

player:             ## create a player account and print its token
	cd backend && uv run rpgpunk create-user

test:               ## backend tests + frontend type-check
	cd backend && uv run pytest -q
	cd frontend && npx tsc -b

build:              ## production frontend build (served by Flask from frontend/dist)
	cd frontend && npm run build

serve: build        ## one process serving everything on :5050
	cd backend && uv run rpgpunk serve --host 0.0.0.0

pull:               ## mirror the live server's data into data-remote/ (needs .remote.env)
	cd backend && uv run rpgpunk pull

remote-backend:     ## run the pulled data on :5051 (log in with the DM token)
	cd backend && RPGPUNK_DATA_DIR=../data-remote uv run rpgpunk serve --debug --port 5051
