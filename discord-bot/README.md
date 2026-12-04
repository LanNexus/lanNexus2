# LanNexus Discord bot

`/game-poll [hours]` posts native Discord polls in the current channel using every
**Published** game from the LanNexus library at the time the poll is created.
Games are grouped by their saved type (for example, FPS or Strategy). Categories
with more than 10 games are split across numbered polls, and a category with
one game gets a **Skip this category** choice. Players can vote for multiple
games in each poll. Discord handles voting and results even when the bot is
offline. The default duration is 1 hour; the range is 1 to 768 hours.

Poll choices show their LanNexus game icon when available. The bot uploads
locally hosted game icons as Discord application emoji and reuses them in future
polls. Choices with missing or unavailable icons still appear as text. Icons
apply to newly posted polls.

## Setup

1. Create an application with a bot in the
   [Discord Developer Portal](https://discord.com/developers/applications).
   Install it in your Discord server with the `bot` and `applications.commands`
   scopes. Give it View Channel, Send Messages, and Send Polls permissions in
   channels where it will be used. No privileged gateway intents are required.
2. From this directory, run `bun install` and copy `.env.example` to `.env`.
   Set `DISCORD_BOT_TOKEN` to the bot token and `DISCORD_GUILD_ID` to your
   Discord server ID (enable Developer Mode to copy it). Set `LANNEXUS_API_URL`
   to the LanNexus API base including its prefix, such as
   `http://localhost:3000/api/v1`. The bot uses the public game listing, so it
   does not need a LanNexus account or token.
3. Run `bun run start`. The bot registers `/game-poll` in the configured server
   on startup. Try `/game-poll hours:2` in a channel there.

Older button-based polls still use `data/polls.sqlite` and require the bot to
be online for voting and results.
