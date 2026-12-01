# Eco City Survival

## Run locally

1. Install Node.js 18 or newer.
2. Run `npm install`.
3. Run `npm run dev` and open the URL printed by Vite.

The app runs locally without Supabase. To enable shared rooms, copy `.env.example`
to `.env.local` and set `VITE_SUPABASE_URL` and `VITE_SUPABASE_KEY`.

## Shared rooms and roles

1. In the Supabase SQL Editor, run or re-run `supabase-setup.sql` after app
   updates. It keeps an existing `game_rooms` table and creates it only when
   missing.
2. Update the app on every device and run it over HTTPS (or localhost during testing).
3. The first browser to create a room is its facilitator. Later browsers join as
   group leaders and select an unoccupied city. The facilitator controls phases,
   trades, crisis requirements, Explore Cards, global emergencies and resets;
   leaders can change resources, claim Explore rewards and verify only their
   assigned city.
4. On the Final Crisis tab, the facilitator can activate the Flood Emergency and
   The End of the World. Flood losses apply once to every city: 2 Water, or
   exactly 2 cards from highest-stock resource categories if Water is insufficient
   (limited by total inventory). The second emergency requires at least one of
   every resource and is enforced during explanation approval. Group leaders
   receive a dismissible alert while an emergency is active.
5. The Explore tab offers two crisis-matched Develop Cards to each city. A group
   can complete one project; costs, effects and confirmed collaboration bonuses
   are applied, with delayed bonuses tracked for later use.
6. Each browser stores its room membership token locally. Clearing that browser's
   local storage removes its membership; do not share the token.
7. The Explore deck rotates Brain Challenge, Fun Task, Resource, Brain Challenge,
   Fun Task, then a random Blank or Deduct card. When an existing room is first
   opened by its facilitator after this deck update, the app migrates its cards
   automatically; group leaders should wait for that facilitator to reconnect
   before drawing or changing room state.

## Production build

Run `npm run build`. The generated site is written to `dist/`.
