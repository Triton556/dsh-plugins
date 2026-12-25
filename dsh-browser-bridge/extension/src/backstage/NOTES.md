# The hidden page

One page of the extension that nobody sees. It wakes the service worker when Chrome has stopped it
(`watch.js`), and it makes the video files (`../abilities/video-maker.js`), since a worker has no
encoder. Chrome allows one such page, so both share it; `index.js` opens it.

What must stay true:

- **The page is there as long as the extension runs.** A stopped worker comes back only through an
  event. Its own timers are gone and the host has ended with it, so without the page the next event
  was the alarm: the bridge was silent for 58 s in a test, and everything an agent called in that
  time failed. With the page it is back in about a second, in two or three on a busy computer.
- **`listenToBackstage` is called while the worker starts**, not after an `await`. Chrome wakes a
  worker only for listeners it knew at once.
- **A worker that dies right at its start is woken less and less often**, up to every 5 s.
- The alarm in `background.js` opens the page again, should it be gone as well.

An open port to a native host keeps a worker alive according to Chrome, and on Windows it does, for
hours. On one Mac with the same Chrome 159 the worker ended about every 35 s, also in the middle of
calls. Why is not known. The log of the host tells it since 2.3.0: `"event":"extension","fresh":true`
means that Chrome had stopped the worker; `false` that only the connection had ended, with the
reason Chrome gave in `ended`.

To check: `node test/e2e.mjs --only="Chrome may stop"`.
