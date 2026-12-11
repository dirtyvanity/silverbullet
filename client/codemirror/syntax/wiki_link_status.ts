import { parseToRef, type Ref } from "@silverbulletmd/silverbullet/lib/ref";
import { isBuiltinPath } from "@silverbulletmd/silverbullet/lib/resolve";
import {
  type ResolveResult,
  resolvePath,
} from "@silverbulletmd/silverbullet/lib/resolve_path";
import type { Client } from "../../client.ts";
import { aliasIndex } from "../../lib/page_meta.ts";

export type WikiLinkStatus =
  | "file-missing"
  | "default"
  | "invalid"
  | "ambiguous";

export const wikiLinkStatusClass: Record<WikiLinkStatus, string> = {
  "file-missing": "sb-wiki-link-missing",
  invalid: "sb-wiki-link-invalid",
  ambiguous: "sb-wiki-link-ambiguous",
  default: "",
};

/** Whether a wiki link's target exists, as seen from the current page */
export function resolveWikiLinkStatus(
  ref: Ref | null,
  client: Client,
): { linkStatus: WikiLinkStatus; resolution?: ResolveResult } {
  let linkStatus: WikiLinkStatus = "default";
  let resolution: ResolveResult | undefined;

  if (!ref) {
    linkStatus = "invalid";
  } else if (ref.path === "" || isBuiltinPath(ref.path)) {
    linkStatus = "default";
  } else {
    resolution = resolvePath(
      ref.path,
      client.currentPath(),
      client.clientSystem.allKnownFiles,
      aliasIndex(client.ui.viewState.allPages),
    );
    if (resolution.ambiguous) {
      linkStatus = "ambiguous";
    } else if (resolution.exists) {
      linkStatus = "default";
    } else if (
      client.fullSyncCompleted ||
      client.clientSystem.knownFilesLoaded
    ) {
      linkStatus = "file-missing";
    }
  }
  return { linkStatus, resolution };
}

/**
 * Builds the `wikiLinkClass` render option, so wiki links in rendered
 * markdown (Lua output, widgets) get the same status classes as editor links
 */
export function buildWikiLinkClass(client: Client): (link: string) => string {
  return (link) =>
    wikiLinkStatusClass[
      resolveWikiLinkStatus(parseToRef(link), client).linkStatus
    ];
}
