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
| `pages.mjs` | What an agent has seen of a page: printed again, it shows only what changed |
| `line.mjs` | One element as one line, the same in lists, refusals and hints |
| `vendor/` | `quickjs-wasi` 3.10.0 and `acorn` 8.19.2, unchanged, with their licences |

## What must stay true

1. **The sandbox has nothing but the bridge.** The WebAssembly module imports a clock, random
   numbers, the four calls for output, and the callbacks given in `worker.mjs`. There are no
   files, no network and no processes to reach. Node's own `vm` is no such wall. Whoever adds
   a callback opens a door: it takes only what `OPS` in `run.mjs` lists.
2. **A program that was stopped never goes on.** Time ran out, the user cancelled, a step was
   refused: answers that come later are dropped, and the next program starts clean.
   Otherwise a loop presses buttons while the agent already does something else.
3. **An element is looked up at the moment of the step.** Rows move and change while a loop
   runs. Role, name and row are compared as whole words by the extension
   (`extension/src/targets.js`), not here, where the list may be seconds old.
4. **A row that says something else is a new decision.** If it differs from what the agent
   saw before this program began, the step stops with `ROW_CHANGED`. A bill that was paid in
   the meantime gets no reminder.
5. **A step that did not bring what was expected stops the program.** A loop that goes on
   after a failed save skips a customer, and nobody notices.
6. **The same form is not sent twice by one program** (`REPEATED`). A loop of attempts on a
   slow page saved a contact two times in a trial.
7. **Every refusal says three things**: what is wrong, whether anything was pressed, what to
   write next. A ready call is offered only when it is what the agent meant. A test walks over
   all codes of the extension, the host and the broker.
8. **A page printed again shows only what changed, and nothing unseen is left out.** Only what
   was printed counts as seen, so a cut answer forgets the page. A program still gets the
   whole text from `tab.look()`: the shortening happens when it is printed.
9. **A question of the page, a new tab and a file are always told.** Programs often do not
   print what a step returned.
10. **What pages say stands in a frame** with a number the page cannot know, marked as
   information.
11. **The example in the help is the most powerful line of it.** In trials agents copied it
   word by word: a bad one spoiled 12 programs, and after it named the state of the row, so
   did 65 of 105 calls instead of none of 206. Change it only with a new trial.

## Checking a change

```
node --test test/program.test.mjs      # sandbox, parser, hints, with a made-up page
node setup.mjs prepare --channel=dev
node test/program-e2e.mjs              # the whole way in a private Chrome, about 30 s
```

Whether agents understand it, only agents show: wording that looks clearer to a person was
worse more than once.
