export type FaqItem = {
  question: string
  answer: string
}

export const faq: readonly FaqItem[] = [
  {
    question: "Which projects can I deploy?",
    answer: "Deplogram supports Vite, Next.js, Node.js, Python, PHP, Go and static sites. For a custom build environment, include a Dockerfile in your project.",
  },
  {
    question: "Can I deploy from a private GitHub repository?",
    answer: "Yes. Connect GitHub and grant Deplogram access to the repository. Add secrets as environment variables in your project settings or import a .env file before you deploy.",
  },
  {
    question: "Can I deploy one app from a monorepo?",
    answer: "Yes. Choose the folder that contains your app as the root directory, then review the build and start commands for that app.",
  },
  {
    question: "Do I need a domain or a server?",
    answer: "No. Deplogram runs your app and provides an HTTPS address on deplogram.app. You can share that address without setting up DNS or managing certificates.",
  },
  {
    question: "What if my deployment fails?",
    answer: "Open the deployment logs and find the first error. If the build failed, check the project folder, dependencies and build command. If the app failed to start, check the start command and environment variables. Fix the issue and deploy again.",
  },
]
