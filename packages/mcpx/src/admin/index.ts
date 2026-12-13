/**
 * No `"use client"` directive here: the consent view is a server component
 * that receives `serverProps` from the plugin, which a client module would
 * lose. Every client component carries its own directive.
 */
export * from "./consent-frame-guard.js";
export * from "./consent-view.js";
export * from "./scopes-field.js";
