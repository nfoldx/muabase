import path from "path";
import { defineConfig } from "vite";

import {
    createPsibaseConfig,
    createSharedViteConfig,
    getSharedUIPlugins,
    verifyViteCache,
} from "../../../vite.shared";

const appDirectory = path.resolve(__dirname);
const headlessSdkSrc = path.resolve(appDirectory, "../../../../sdk/ts/src");
verifyViteCache(appDirectory);

export default defineConfig((config) => ({
    plugins: [
        createSharedViteConfig({
            manualChunks: {
                vendor: ["react", "react-dom", "react-router-dom"],
            },
        }),
        createPsibaseConfig(config, {
            appDirectory,
            additionalAliases: [
                {
                    find: "@muabase/sdk",
                    replacement: headlessSdkSrc,
                },
            ],
        }),
        ...getSharedUIPlugins(),
    ],
    build: {
        minify: true,
        sourcemap: false,
    },
}));
