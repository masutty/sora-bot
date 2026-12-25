# Design

How the bot looks and reads in Discord. For how the code is built, see the [README](README.md) and [src/core/README.md](src/core/README.md).

## Principles

1. **The layout explains itself.** If a screen needs a paragraph of help, change the screen.
2. **One place per job.** One menu to change something, not five commands.
3. **Show how things are now**, then what can be changed.
4. **Never lose what someone typed.** When a form is refused, give the text back.

## Building blocks

New messages use Components V2: one container with a color, and the buttons that act on all of it below. Start from these before you make your own:

| Need | Use |
|---|---|
| Success, error, warning, plain text | `EmbedFormatter` |
| A yes or no question | `confirm` |
| Pages | `paginate`, or `paginationRow` in your own screen |
| Tabs | `tabs` |
| Steps in order | `flow` |
| Rows with a button each | `addItems` |

## Layout

- The title is `### Title`, or a bold line for a small message.
- Details are bullets with a bold label. What belongs to a bullet goes right under it, with `>`:

  ```
  - **Member:** @someone
  - **Reason:** spam
  > ✅ Delivered
  ```

- Put a divider between groups, not between every line.
- Put a short note inside the section, beside its button (`notesBeside: true`). At full width it looks detached from its title.
- Use `-#` small text rarely. An introduction is normal text.
- Escape the dot of a numbered bold title: `**1\. Run the setup**`. Otherwise Discord reads a list and leaves a gap below.
- Show dates as `<t:…:R>`, so everyone sees their own time.

## Color

The container's color tells the state. A screen without a state is blurple.

| Color | Hex | Meaning |
|---|---|---|
| Blurple | `#5865f2` | Neutral, or waiting for you |
| Yellow | `#f0b232` | Warning, or waiting for someone else |
| Green | `#248046` | On, done |
| Red | `#da373c` | Destructive, or broken |

`EmbedFormatter` has its own colors for success, error, warning and info. A color can also belong to the subject, like a biome or a rarity. Color is never the only sign: the words say it too.

## Buttons and selects

- The label is the action: "Turn off", "Send feedback". Not "OK" or "Click here".
- **Primary** is the main action, **Success** confirms or turns on, **Danger** removes or turns off, **Secondary** is everything else. At most one Primary, besides the page number.
- A button that switches something already shows the state. Don't repeat it next to it.
- Ask before something that can't be undone, and say what will be lost.
- Navigation comes last: Back, then Close.
- A select shows what is chosen now.

## Words

- Short, plain English. One full sentence is better than three fragments.
- Say what happened, then what to do: "In #reports I still need: Attach Files."
- Don't announce the obvious, like "This button saves your changes".
- Don't use "·" between items. Use a new line, a comma or a bullet.
- Use the same word for the same thing on every screen.
- Use the bot's name as it is in Discord. Whoever runs the bot chooses it, so never write it in the code.
- Use the server's own prefix when you show a prefix command.

## Errors

| Kind | What the user sees |
|---|---|
| The user can fix it | What is wrong and what to do. No Error ID |
| The bot lacks a permission | That a permission is missing and who can fix it. No Error ID |
| Unexpected | A short apology and the Error ID, with **Report this** when feedback is on |

An error is private when Discord allows it. An old button still gets an answer, never "This interaction failed".

## Text from users

- Never let it ping anyone.
- Quote it or give it its own block, so it can't look like the bot's own words.
- Escape headings and links that hide their address.
- Cut long text with "…" and offer a way to read all of it.

## Limits

Test the longest case, not the usual one.

| Limit | Value |
|---|---|
| Text in one Components V2 message | 4000 characters |
| Components in one message, nested ones included | 40 |
| Buttons in a row | 5 |
| Options in a select | 25 |
| Fields in a modal | 5 |
| Modal title and field label | 45 characters |
| `customId` | 100 characters |

## Checklist

- [ ] It still makes sense without its helper text
- [ ] It works on a phone: short labels, no wide code blocks
- [ ] Empty, one item, many items and the longest text were tried
- [ ] Nothing pings by accident
- [ ] Every button answers, also after a restart
