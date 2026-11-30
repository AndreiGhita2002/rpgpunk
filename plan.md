# RPG punk -- a platform for a Cyberpunk RED ttrpg campaing

This project will be a platform inspired by roll20 and other rpgs for hosting a Cyberpunk RED campaign. 

It will consist of a web frontend and a db for storing stuff. 

Tech stack: flask backend + typescript react frontend. DB can be anything, but it should probably be a no-sql one because it is hard to say what types of data we will have (they most likely wont be static) and we also dont need too much performance.

## UX

### Login UX flow
- Users will log in with an unique access token then set their name and colour (can pick any hex code).
 - They will reuse the same unique access token (a 16 character string) for logging in. NOTE: we should be able to re-issue tokens, so do not use tokens as internal user IDs.
 - The DM also logs in with an unique access token, but she will have a different experience afterwards.
- The next step is character creation: the user will be able to set all value in their character sheet 
 - we assume they will create the character on their own, and that they will only use the website as a way to keep track of their character
 - the user will also be able to upload an already filled character sheet, like the pdf in this directory.
- Then they will be thrown on the main page, that has the rest of the features. Future logins will go straight to the main page

### Main board UX
Layout: the main element will be the main board, where the DM can drag game elements into (like images, game sheets, enemies, players etc.). On the left side we have a drawer that when expanded pulls out the current players map. At the bottom of the screen (like a mac dock) the players has a drawing tool for drawing on the game board. On the left side, also expandable, we have the game log, where the dice rolls and game chat will be.

Main Board: the center element of the webpage. Game elements can be placed here by the DM. The DM is also able to move, resize, change their z-index and delete them. These game elements consist of things like maps, player characters, npc etc. 

Main board dock: contains tools for editing the main board. Players only have access to a drawing tool (with their colour). The DM has the drawing tool with any colour, has a grab tool, a resize tool and a delete tool. Additionally, the DM will be able to drag resources into an area on the dock where game resources are stored. Game resources can be dragged onto the board to be displayed to other players. This design is similar to how assets work in the unity editor or other similar editors.

Player sheet (left drawer): contains the cyberpunk character sheet of the current player. The DM can switch between character sheets and edit any value on any sheet. Keep a log of edits so we can undo. 

Game log (right drawer): here players are able to do dice rolls as well as chat with each other. There is a tool for selecting what kind of die and how many, as well as a text box for entering how many dice in the standard ttrpg format (eg. 2d12 rolls two d12 die). DM and players can both roll die, and the result is visible to everyone by default, but the DM dice have an option to be hidden (in which case the log says that there has been a hidden roll to the player).

Character sheets: players each have their character sheet on the left side, but the DM can also drag them onto the board. There will also be stat sheets for enemies/npcs, that are editable by the DM also be dragged onto the board
 
### Design
Will be cyberpunkish in a computer terminal style. The colour scheme should match my oh-my-zsh theme. Borders and stuff should look like they are made out of characers, similar to cool CLI programs. More on design later

## Backend
These are the main things we need to store and update in the DB:
- Users: name, favourite colour, associated character sheet.
- Character sheets: contain character stats, cybernetics, backstory, etc. 
- Game Resources: these are the things the DM can drag onto the game board. They include: images, gifs, pdfs, character/npc sheets.

Flask will function as a middleware layer.
