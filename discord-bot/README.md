# LanNexus Discord bot

`/game-poll [minutes]` posts a poll in the current Discord channel using every
**Published** game from the LanNexus library at the time the poll is created.
Voters can page through the choices and each person gets one vote, which they can
change until the deadline. The default is 60 minutes; the range is 1 to 10,080
minutes (one week). The **Results** button shows live counts and remains
available after voting ends.

## Setup

1. Create an application with a bot in the
   [Discord Developer Portal](https://discord.com/developers/applications).
   Install it in your Discord server with the `bot` and `applications.commands`
   scopes. Give it View Channel, Send Messages, and Embed Links permissions in
   channels where it will be used. No privileged gateway intents are required.
2. From this directory, run `bun install` and copy `.env.example` to `.env`.
   Set `DISCORD_BOT_TOKEN` to the bot token and `DISCORD_GUILD_ID` to your
   Discord server ID (enable Developer Mode to copy it). Set `LANNEXUS_API_URL`
   to the LanNexus API base including its prefix, such as
   `http://localhost:3000/api/v1`. The bot uses the public game listing, so it
   does not need a LanNexus account or token.
3. Run `bun run start`. The bot registers `/game-poll` in the configured server
   on startup. Try `/game-poll minutes:15` in a channel there.

The bot needs to be running to handle button clicks. Polls and votes are stored
in `data/polls.sqlite` and survive restarts; keep that directory when upgrading.
