# browser_run: how it works

An agent sends a short JavaScript program instead of one tool call for every step.

```
code ── parse.mjs ── engine.mjs ── worker.mjs (a thread) ── QuickJS in WebAssembly
        mistakes,     one sandbox    runs it, asks for            api.js: browser, tab,
        lasting       per agent      steps one by one             inspect, pause
        variables          │
                        run.mjs ── broker ── extension
                        steps, refusals, the page after them; hints.mjs says what to do next
```

| File | Job |
| --- | --- |
| `help.txt` | The description of the tool. The only help an agent gets, so every line costs tokens in every step |
| `parse.mjs` | Finds mistakes with line and column before anything runs. Makes `const tab = …` last for the next program and puts `await` before steps where it was forgotten |
| `api.js` | The functions a program sees. It runs inside the sandbox and knows nothing of Chrome |
| `worker.mjs`, `engine.mjs` | One sandbox per agent, with limits for time and memory |
| `run.mjs` | Carries out the steps, keeps the list of what was done, frames what pages say |
| `hints.mjs` | For every refusal: did anything reach the page, and what to write next |
| `attempts.mjs` | Notices when a loop is about to send the same thing a second time |
| `words.mjs` | When words name a text; a copy of `extension/src/words.js`, a test keeps them the same |
| `line.mjs` | One element as one line, the same in lists, refusals and hints |
| `vendor/` | `quickjs-wasi` 3.10.0 and `acorn` 8.19.2, unchanged, with their licences |

## What must stay true

1. **The sandbox has nothing but the bridge.** The WebAssembly module imports a clock, random
   numbers, the four calls for output, and the callbacks given in `worker.mjs`. There are no
   files, no network and no processes to reach. Node's own `vm` is no such wall. Whoever adds
   a callback opens a door: it takes only what `OPS` in `run.mjs` lists.
2. **A program that was stopped never goes on.** Time ran out, the user cancelled, a step was
   refused: answers that come later are dropped, a loop that ran beside the refused step
   begins nothing new, and what was left in the queue runs out without effect before the next
   program. Otherwise buttons are pressed while the agent already does something else.
3. **An element is looked up at the moment of the step.** Rows move and change while a loop
   runs. Role, name and row are compared as whole words by the extension
   (`extension/src/targets.js`), not here, where the list may be seconds old.
4. **A row that says something else is a new decision.** If it differs from what the agent
   saw before this program began, the step stops with `ROW_CHANGED`. A bill that was paid in
   the meantime gets no reminder.
5. **A step that did not bring what was expected stops the program.** A loop that goes on
   after a failed save skips a customer, and nobody notices.
6. **The same thing is not sent twice by one program** (`REPEATED`, `attempts.mjs`). A loop of
   attempts on a slow page saved a contact two times in a trial. A press is on record from the
   moment it goes out; only a refusal that says nothing was sent takes it off.
7. **Every refusal says three things**: what is wrong, whether anything was pressed, what to
   write next. A ready call is offered only when it is what the agent meant. A test walks over
   all codes of the extension, the host and the broker.
8. **What a program did not notice is told.** A question of the page, a new tab, a file that
   began to load, a refused step that nobody waited for: programs often do not print what a
   step returned, and would end as if all was well.
9. **What pages say stands in a frame** with a number the page cannot know, marked as
   information.
10. **The row of an element is written only where it tells twins apart** (`line.mjs`). At every
   element it was a third of all that agents read. It can be named for every element, and
   `tab.look({row})` always shows it.
11. **An open dialog comes first.** After a refusal only the dialog is shown and the page behind it
   is counted; `tab.look({role: "dialog"})` gives all that stands in it.
12. **A long page is cut when it is printed, never when a program reads it.** In a real task two whole
   pages of 26 000 characters were most of what ten programs printed. `inspect(await tab.look())`
   shows 12 000, names the headings of the rest and how to get there. Cutting what `look()` returns
   would make a program believe that something is not on the page. Not tried with agents yet.
13. **The example in the help is the most powerful line of it.** In trials agents copied it
   word by word: a bad one spoiled 12 programs, and after it named the state of the row, so
   did 65 of 105 calls instead of none of 206. Change it only with a new trial.

## Tried with agents and left out

Each on the same tasks as what is here now, 18 to 30 runs.

- **The page after every program that did something**, not only after one that stopped: as
  right, but 26 % more tokens. Three of four such programs print the page anyway.
- **A page printed again shows only what changed**: no fewer tokens and slightly more steps.
  Agents asked for the whole page as soon as they knew how.
- **A short description, the rest on request**: more steps and half as many tokens again.
- **The separate tools**: 23 of 24 right against 24 of 24, with twice the steps (47 and 22) and
  four times the tokens (1.1 and 0.28 million) on eight tasks that others had written.

## Checking a change

```
node --test test/program.test.mjs test/words.test.mjs   # sandbox, parser, hints, choice of elements
node setup.mjs prepare --channel=dev
node test/program-e2e.mjs              # the whole way in a private Chrome, about 30 s
```

Whether agents understand it, only agents show: wording that looks clearer to a person was
worse more than once.
