# Muixon

Muixon is a local AI chat, image generation and coding workspace based on Noxium's workflows. It integrates official free model providers, including the installed OpenCode and Freebuff clients.

## Open Muixon

With Node.js 20 or newer:

```powershell
npm install
npm start
```

Visit [http://127.0.0.1:4173](http://127.0.0.1:4173/). Desktop and Android downloads are available from **Download apps** when the corresponding builds are present.

## Model connections

| Provider | Models and access |
| --- | --- |
| NVIDIA Build | All eight original Noxium engine profiles plus additional free trial models. Connect a free NVIDIA API key or set `NVIDIA_API_KEY`. |
| OpenRouter | Free Models Router and a live catalog of zero-price `:free` chat models. Sign in from Providers, enter a free API key, or set `OPENROUTER_API_KEY`. |
| OpenCode | Muixon for Windows includes the official OpenCode engine. Free hosted models use its local server for chat and Code Mode. Use **OpenCode sign-in** in Providers for its official account flow. The **OpenCode local** entries use OpenCode with Muixon's installed local Qwen runtime. |
| Freebuff | The official ad-supported CLI runs interactively inside Muixon. Choose a model in its native picker, then use **Send task** to paste and submit the request in one step. Muixon follows the native saved transcript for the current chat and syncs generated responses into the conversation. Use **History**, **Resume last**, or **Resume by ID** to return to a native session, and **Save to Muixon** for a manual import. Native model choices depend on the current plan and usage allowances shown in Freebuff. |
| AI Horde | Live community-hosted chat models, including Qwen, Gemma and Llama. No account or API key is required for anonymous requests. An optional Horde key can improve access. |
| Local | Download Qwen3 4B or Qwen2.5 Coder 1.5B in Providers on Windows x64. Model weights and the portable llama.cpp runtime are verified against published SHA-256 values. Inference runs on the host's GPU or CPU without an account or network connection. |

Install Freebuff, and install OpenCode separately on hosts that lack the bundled Windows engine.

```powershell
npm install -g opencode-ai freebuff
```

Providers retain their free usage quotas and account requirements. OpenCode's specialized Jev decision endpoint is outside the chat catalog. Muixon limits OpenRouter requests to zero-price routes. Equivalent model aliases are displayed with their actual provider, and the provider panel includes a live response test and a keyless chat shortcut.

Open **Models** to search the providers, review capabilities, select a model, and test a short live response. Freebuff opens its interactive picker. OpenCode resumes the native session when a conversation's prior messages and configuration match, preserving native tool context without replaying the whole prompt history. Changed history, project, permissions, model or skills starts a new native session.

Freebuff's terminal stays open while the model works. In Free Chat, each Muixon conversation has its own project directory for automatic transcript sync. Code Mode follows newly created native chats matching the submitted task, and resumes a known native chat by its exact ID. Close the terminal after the response has synced, or use **Save to Muixon** when manual import is needed.

- [NVIDIA models](https://build.nvidia.com/models)
- [OpenRouter free models](https://openrouter.ai/collections/free-models)
- [OpenCode Console models](https://opencode.ai/docs/console/models/)
- [Freebuff model documentation](https://freebuff.com/docs/models)
- [AI Horde API](https://oai.aihorde.net/docs)
- [Qwen3 4B GGUF](https://huggingface.co/Qwen/Qwen3-4B-GGUF)
- [llama.cpp](https://github.com/ggml-org/llama.cpp)

## Image generation and live search

Ask for an image or select **Create image**. FLUX.2 Klein 4B, FLUX.1 Schnell and FLUX.1 Dev use Black Forest Labs' official public Hugging Face Spaces APIs by default, with limited shared free GPU time. An optional Hugging Face token provides your own allowance. Connect a Cloudflare Workers Free account for Klein, Schnell or FLUX.2 Dev, or replace the hosted FLUX.1 Dev route with a local ComfyUI workflow. For ComfyUI, export the API-format workflow and insert `{{prompt}}` in the positive prompt node before pasting the JSON into Providers.

Ask about current topics or turn on **Web search**. Muixon uses Tavily's official keyless search, displays linked results, and passes sources to the selected AI model when connected. An optional Tavily key provides a separate free monthly allowance.

- [Hugging Face Spaces API access and quota](https://huggingface.co/docs/hub/spaces-api-endpoints)
- [Cloudflare Workers AI pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/)
- [Tavily keyless search](https://docs.tavily.com/documentation/keyless)

## Workspaces and accounts

- **Free Chat** supports reasoning, web sources, generated images and drag-and-drop text or image attachments up to 5 MB. File types are validated on the server.
- **Code Mode** works in a selected local folder. Direct API agents list, read and write files and show terminal output when commands are enabled. OpenCode and Freebuff use their native coding clients.
- **Skills and MCPs** are stored with conversations. Direct API models and OpenCode accept configured HTTPS MCP endpoints. Freebuff uses its native MCP configuration and receives saved skills with the task.
- **Owner account** supports sign-in, log-out, account deletion and revision-aware synchronization of chats and skills across clients of the same Muixon host. Muixon accounts are independent of Noxium's hosted account system.
- **Conversation management** includes searching chat titles and contents, renaming, copying responses, exporting JSON or Markdown, and importing a Muixon JSON conversation, Freebuff JSON conversation, or text transcript. Freebuff's interactive **Save to Muixon** uses its official export command and brings the completed messages into your current session. Use **Export chat** for the native Markdown file.
- **Provider credentials** are encrypted on the host and retained across restarts. The desktop client uses its application data directory when it starts an independent host. Keep local application data private.

## Windows and Android

```powershell
npm run desktop
npm run build:windows
npm run build:android
```

`build:windows` creates `downloads/Muixon-Setup.exe` using Electron and NSIS. It is unsigned for local installation. `build:android` uses Android SDK platform 36, build tools 36.0.0 and a JDK to create `downloads/Muixon-Android.apk`, signed with a locally generated certificate. The Android build bundles esbuild's WebAssembly compiler.

### Local projects on Windows

Open **Code Mode → Choose folder**. Use **Browse** in the desktop app, reopen a recent project, or choose **New project** to create an empty folder or a Node.js, web, or Python starter. Select a source file to edit it, or use **New file** to add one. File saves detect changes made on disk while a file is open.

**Build & run** finds tasks from project files, including npm scripts, .NET, Cargo, Maven, Gradle, Make, and Python. Tasks run in a local PowerShell terminal and report the exit code. **Terminal** opens the same shell for other commands in the project folder. Install the toolchain your project needs on Windows. Enable **Allow terminal commands** for a Code Mode agent to run commands itself.

### Local projects on Android

Open **Local projects** in the APK. Create a JavaScript or TypeScript web project, or **Import ZIP** to copy an existing project into app storage. Edit files, choose an entry such as `src/main.ts`, then select **Build & run**. The bundled compiler resolves relative imports and bundles JavaScript, TypeScript, JSX, CSS, and JSON on-device. The local preview includes console output. **Export ZIP** saves a portable copy of source files and the latest build through Android's system file picker. Projects stored only in the app are removed if its data is cleared or it is uninstalled.

The Android built-in compiler produces browser bundles. npm package resolution, desktop shells, and native Android SDK builds use a separate toolchain. Free Chat, images, account sync, and hosted models are available by connecting the APK to a Muixon HTTPS host. Local project creation, editing, compilation and preview work with no host or Internet connection.

### Connect another device

Create the owner account in Muixon on the host computer. For private network pairing, open **Download apps → Android pairing on Wi-Fi**, select the host's private IPv4 address, and start pairing. Download the Muixon CA certificate and install it through Android's security settings as a CA certificate. With both devices on the same private network, enter the displayed HTTPS address in the Android app and sign in. Only enable pairing on a network you trust, and stop the listener from the pairing dialog when finished. The CA is retained for future pairing sessions and the displayed port may change after a restart.

For an independently hosted HTTPS connection, configure a reverse proxy with a trusted HTTPS origin that you control, or configure the server to serve HTTPS with an existing valid certificate.

For a reverse proxy, set `MUIXON_PUBLIC_ORIGIN` to the external HTTPS origin, preserve the original Host header, and forward to `127.0.0.1:4173`. Forward the `X-Forwarded-Proto: https` header. For direct HTTPS serving, also set `MUIXON_BIND_HOST`, `MUIXON_TLS_CERT` and `MUIXON_TLS_KEY` to the intended bind address and certificate files. Muixon defaults to loopback and requires its owner account for remote requests. Remote file access, Code Mode, terminal connections and provider configuration remain host-only.

Open the Android app, enter the HTTPS origin and sign into the same owner account.

## Development

```powershell
npm run check
```

Environment options include `PORT`, `MUIXON_DATA_DIR`, `MUIXON_DEFAULT_FOLDER`, `MUIXON_PUBLIC_ORIGIN`, `MUIXON_BIND_HOST`, `MUIXON_TLS_CERT` and `MUIXON_TLS_KEY`.
