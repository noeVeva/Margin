# Margin — a quieter way to read

Margin opens PDFs on your device and puts reading help beside the page. Double-click a word to look it up, or drag across a sentence or paragraph for a short summary. It ships with a two-page sample and works without an API key.

## Start reading

1. **Unzip the source archive.** Install a current [Node.js LTS](https://nodejs.org/) release (Node **22.13 or newer**, with npm **9 or newer**).
2. Open a terminal in the extracted `pdf-reader` folder:
   ```sh
   npm ci --omit=dev
   npm start
   ```
   On macOS or Linux, `bash entrypoint.sh` runs both steps. In the project workspace you can use `bash project/entrypoint.sh` instead.
3. Visit **[http://127.0.0.1:4173](http://127.0.0.1:4173)**. Try **Look up “canopy”** or **Summarize a paragraph** on the sample. To read your own document, choose **Open PDF** or drop one PDF into the reader. The toolbar moves between pages and controls zoom.

On a touch device, use the browser’s selection handles to highlight text, then tap **Reading note** to jump to the result. On a desktop, the result appears automatically in the companion panel. Press **Ctrl+C** in the server terminal to stop Margin.

## Optional: enable Gemini

1. Create a key in [Google AI Studio](https://aistudio.google.com/apikey) for an eligible **Free** project. Review the [API key guide](https://ai.google.dev/gemini-api/docs/api-key) for current project and verification requirements. To avoid charges, do not attach billing or use a billed key.
2. Copy `.env.example` to `.env` in `pdf-reader` (use `cp .env.example .env` on macOS/Linux or `Copy-Item .env.example .env` in PowerShell). Set `GEMINI_API_KEY` in that file. Keep it private; do not put it in browser code or commit it.
3. Restart Margin. Turn on **Use Gemini for selections** in the app and make a new selection. Opt-in resets whenever the app reloads. Changing the switch does not send the previous selection.

The default model is [`gemini-3.1-flash-lite`](https://ai.google.dev/gemini-api/docs/models/gemini-3.1-flash-lite#pricing), which Google documents as offering free text input/output for eligible projects. Availability varies by region, project, and model. Check [current API rate limits](https://ai.google.dev/gemini-api/docs/rate-limits) or [your own limits in AI Studio](https://aistudio.google.com/rate-limit). You can override `GEMINI_MODEL` with a Gemini text model that supports structured outputs and is available to your project. Margin has its own per-process guardrails: **12 requests per rolling minute, 120 per rolling 24 hours, and 2 concurrent requests**. These are app limits, not guarantees of Google quota or a billing cap. Provider errors, including exhausted quota, are shown in the companion panel.

| Mode | Single word | Sentence or paragraph |
| --- | --- | --- |
| **Local** (default) | Includes one hand-written note for “canopy” in the built-in sample. Other words are not looked up. | Selects one or two sentences from the highlight when possible. An already short sentence may be unchanged. This is an excerpt, not AI or a paraphrase. |
| **Gemini** (opt-in) | Requests a meaning and synonyms for the selected word, using a short nearby excerpt when available. | Requests a concise summary of only the highlighted passage. |

## Privacy and limits

- Your PDF opens in the browser using [Mozilla PDF.js](https://mozilla.github.io/pdf.js/). Margin does not upload your PDF or filename, store a document history, or contact third parties in local mode. The bundled sample and viewer assets are served by the Margin server.
- With Gemini enabled, a selection goes through the Margin server to Google. It sends up to **80 characters for a word** plus **420 characters of nearby context**, or **3,000 characters for a passage**, plus fixed model instructions. It does not send the full file, page, or filename. The app does not save or log excerpts; Google’s [terms](https://ai.google.dev/gemini-api/terms) explain how it handles submitted content, including potential use to improve products on the free tier. Leave AI off for sensitive text.
- The reader opens one PDF up to **50 MiB** and selects text on one page at a time. It can display scans but does not run OCR. Password-protected files need an unlocked copy. PDF links/forms and active content are not enabled. Text order and selection fidelity depend on how the PDF was authored; multi-column text, complex scripts, or malformed text mappings may yield imperfect excerpts. Very large images can be omitted to limit memory use.
- Use a current Chrome/Chromium, Firefox, Edge, or Safari. Automated testing was in Chromium, not every browser or a physical touch device.
- The server binds to `127.0.0.1` by default. Set `PORT` if 4173 is busy. Environment variables override `.env`. If intentionally deploying behind a proxy, set `APP_ORIGIN` to the HTTPS origin, preserve the external `Host` header, and add authentication and deployment-specific limits at the proxy. Same-origin checks and in-memory limits are not authentication. Do not expose an unauthenticated server using a private key.

## Run the checks

```sh
npm ci
npm test                         # selection logic and HTTP API tests
npx playwright install chromium  # install once; OS dependencies may be needed
npm run test:browser              # real reader with temporary loopback servers
```

The browser suite covers local rendering, actual mouse word and multi-line text selections, page and zoom controls, upload and file errors, drag-and-drop, the scanned-page notice, a narrow touch-emulated layout, and the Gemini opt-in and quota/fallback paths against a mocked provider. The test server never calls Google; authenticated live provider behavior was not tested. Set `CHROMIUM_EXECUTABLE` to a locally installed compatible Chromium for the browser tests, or `MARGIN_SCREENSHOTS` to a folder to save desktop and mobile screenshots. The main app never needs Playwright or the demo-generator dependency. `npm run demo:build` regenerates the included original sample from source.
