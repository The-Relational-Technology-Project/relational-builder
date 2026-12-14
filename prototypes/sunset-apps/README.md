# Sunset Apps: two takes on a neighborhood app store

Two single-file demos of how a place can show the relational tech its
neighbors have made. They are examples to remix, not a standard. Same nine
tools in both (the ones built in the Sunset, taken from the gallery seeds),
two different ways in.

- `map.html`: a drawn map of the Sunset as the way to discover. Each tool is a pin
  with an area it reaches (one block, the Outer Sunset, all of the Sunset).
  Search an address or a corner and get what reaches it, closest to home
  first. Knowy is the concierge. Office hours are posted.
- `library.html`: shelves sorted by what people come in looking for. Knowy
  is the librarian and pulls books forward. Every shelf keeps an empty spot
  that links to Relational Builder.

Open either file in a browser. No build step, no network calls besides the fonts.

## What is real and what is a stand-in

- The tools, their links and their descriptions are real.
- **Pin spots are placeholders**, except Cozy Corner and the block party
  page (48th Ave between Lincoln and Irving). Move them in `TOOLS`.
- **Office hours** have a time (Thursdays, 2 to 4pm) and no place yet. Set
  `PLACE.hours.where`.
- **Knowy is a script here.** It matches words against the list and says
  "I don't know" otherwise. A built version would answer through the
  Builder's `ai_chat` capability, or hand off to knowy.org.
- **The map is drawn, not tiled.** The Sunset grid is regular enough that
  the grid is the geocoder: avenue addresses resolve by house number (1200
  at Lincoln, 100 per street), corners resolve exactly. House numbers on the
  east-west streets only resolve for the streets in `STREET_STARTS`, which
  were set from a few known addresses and should be checked. A place without
  a grid would use a real map and geocoder instead.

## To remix

Each file has a block at the top of its script marked "the parts to change":
`PLACE`, then the list of tools, then the grid or the shelves.
