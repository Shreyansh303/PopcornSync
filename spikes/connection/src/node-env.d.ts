// vite.config.ts reads BASE_PATH; the project does not depend on @types/node.
declare const process: { env: Record<string, string | undefined> };
