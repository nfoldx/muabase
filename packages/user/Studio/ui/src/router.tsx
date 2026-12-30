import { Suspense, lazy } from "react";
import { createBrowserRouter } from "react-router-dom";

import { StudioLayout } from "./components/studio-layout";
import { ActionsPlaygroundPage } from "./pages/actions-playground-page";
import { AgentsHubPage } from "./pages/agents-hub-page";
import { EdgeConsolePage } from "./pages/edge-console-page";
import { InvariantsStudioPage } from "./pages/invariants-studio-page";
import { OverviewPage } from "./pages/overview-page";
import { SdkGeneratorPage } from "./pages/sdk-generator-page";
import { SqlWorkbenchPage } from "./pages/sql-workbench-page";
import { TableExplorerPage } from "./pages/table-explorer-page";

const CloudConsolePage = lazy(() =>
    import("./pages/cloud-console-page").then((m) => ({
        default: m.CloudConsolePage,
    })),
);

export const router = createBrowserRouter([
    {
        path: "/",
        element: <StudioLayout />,
        children: [
            {
                path: "/",
                element: <OverviewPage />,
            },
            {
                path: "/tables",
                element: <TableExplorerPage />,
            },
            {
                path: "/sql",
                element: <SqlWorkbenchPage />,
            },
            {
                path: "/actions",
                element: <ActionsPlaygroundPage />,
            },
            {
                path: "/edge",
                element: <EdgeConsolePage />,
            },
            {
                path: "/invariants",
                element: <InvariantsStudioPage />,
            },
            {
                path: "/sdk",
                element: <SdkGeneratorPage />,
            },
            {
                path: "/cloud",
                element: (
                    <Suspense
                        fallback={
                            <div className="text-muted-foreground flex h-40 items-center justify-center font-mono text-xs">
                                Loading Muabase Cloud Console…
                            </div>
                        }
                    >
                        <CloudConsolePage />
                    </Suspense>
                ),
            },
            {
                path: "/agents",
                element: <AgentsHubPage />,
            },
        ],
    },
]);
