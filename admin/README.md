# Deplogram infrastructure administration

This application uses the NairaCloud control-plane administrator API to manage infrastructure, including probing and onboarding nodes. It runs separately from the customer dashboard and requires an administrator account on the control plane.

Install dependencies with `npm ci --prefix admin`, set the variables below, then run `npm run dev:admin` from the repository root. The app listens on port 3003. Run `npm run build:admin` for a production build.

Set `NEXT_PUBLIC_API_URL` and `API_URL` to the origin of the NairaCloud control plane serving the `backend/nairacloud` API. Set `NEXT_PUBLIC_ADMIN_URL` to this application's public origin and `NEXT_PUBLIC_WS_URL` to the control plane WebSocket origin. Configure the control plane's CORS and cookie domain for the admin origin. The API, its worker, MongoDB and Redis must be running for onboarding jobs to execute.

The application uses NairaCloud administrator sessions, not Deplogram customer sessions. The API enforces the administrator role. Server onboarding connects to the supplied host over SSH and installs infrastructure software.

## Onboarding a server

Build the Linux amd64 node-agent executable with `cd backend/nairacloud/apps/node-agent && CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -ldflags="-s -w" -o node-agent .`, then upload it on **Agent Releases** and activate it. The onboarding worker uses that release for new servers and checks the transferred file's SHA-256. With no active release, it uses the worker's locally configured agent binary as before.

On the **Nodes** page, enter the server and SSH details, probe it, and start onboarding. After installation, the worker checks the agent's health endpoint and authenticated capacity endpoint on the server. These results appear in the node's command log. Failed checks cause onboarding to retry and ultimately report a failure.

The API and worker that the admin app connects to must run the matching code from this repository for these changes to take effect.
