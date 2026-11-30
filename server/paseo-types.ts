import type { PluginHandlerContext, PluginHookPayload } from "@getpaseo/plugin/server";

/**
 * Derive host SDK types exclusively through `@getpaseo/plugin/server` so bundled
 * registry installs (which do not run `npm install` or ship `node_modules`) never
 * reference transitive packages like `@getpaseo/client` or `@getpaseo/protocol`.
 */
export type PaseoApi = PluginHandlerContext["paseo"];
export type AgentPermissionRequest = PluginHookPayload<"agent.permission.before">["request"];
export type AgentPermissionResponse = PluginHookPayload<"agent.permission.after">["resolution"];
