# Runtime detection

Deplogram's GitHub import and CodePad detection use the published
`@vercel/fs-detectors` framework engine with the matching `@vercel/frameworks`
catalogue. Repository data is exposed as a read-only virtual filesystem; no
application code, install command, local filesystem lookup or build is executed
during detection.

- Dockerfile takes priority. Recognized Next.js, Vite, Node server frameworks
  (including NestJS, Express, Hono, Fastify, Nuxt, React Router, and SvelteKit),
  and Python web frameworks are translated into the existing runtime IDs and
  build/start/port suggestions. Go, PHP, plain HTML, package-script and legacy
  markers remain supported as fallbacks.
- GitHub reads the selected branch and root directory, including common nested
  framework entrypoints in `src` and `cmd`. A scan has a 15-second shared
  deadline, at most 32 API requests, six concurrent requests, deduplicated
  content reads, and a 256 KiB per-file content limit. Interrupted reads and
  unsupported frameworks fall back to the existing detection rules.
- Detection is a suggestion, not a guarantee of build or runtime compatibility.
  Frameworks with custom entrypoints, output directories, or server adapters
  may need explicit build/start/output settings. Vercel-specific builders and
  service deployment functions are not used. Existing user settings are
  unchanged; the detection API response shape is unchanged.
- Environment templates provide variable names only, never values.
- The resolved package versions are locked, including scoped compatible
  security updates for upstream transitive dependencies. We use the framework
  matcher only, not the upstream glob/YAML/TOML/service execution APIs.

Run the detector tests from the backend:

```sh
npm test -- src/deplogram/git/runtime-detection.spec.ts
```
