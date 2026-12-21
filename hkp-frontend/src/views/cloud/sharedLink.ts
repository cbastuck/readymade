import { CoordinatorDescriptor } from "../../common";
import { isLoopbackOrigin } from "../../core/runtimeReach";

/**
 * A link to a board somebody shared.
 *
 * It names three things: the coordinator the board is deployed on, its owner,
 * and the board. Beside them it may carry what the board's facade opens on —
 * a panel, and the state keys the facade declares linkable
 * (`facade/link.ts`) — which the facade reads and writes itself. It is not a
 * credential — opening
 * it gets a person nowhere unless the board's member list names the address
 * they sign in with.
 *
 * Because it names a coordinator, it names somewhere this client would send
 * the person's sign-in. So a link is acted on only for a coordinator the
 * person already keeps; one naming any other host has to be agreed to first
 * (`isKnownCoordinator`). Otherwise a link would be a way to collect tokens:
 * anybody can write one pointing at a server of their own.
 */

export type SharedBoardLink = {
  /** The coordinator's base address, as a client keeps one. */
  coordinatorUrl: string;
  /** The owner's id, as the coordinator knows them. */
  owner: string;
  boardName: string;
};

/** Where the cloud view lives in every host that has one. */
const CLOUD_PATH = "/cloud-boards";
const DEFAULT_MEMBER_WEBAPP_ORIGIN = "https://readymadeit.com";

/**
 * The website that serves member links, optionally overridden for local builds.
 *
 * An override on this machine's loopback is a website only this machine
 * reaches. A link that is opened elsewhere — scanned from a QR code — gets the
 * hosted one instead, which is the one a phone can open.
 */
function memberWebappOrigin(forAnotherDevice: boolean): string {
  const configured = import.meta.env.VITE_MEMBER_WEBAPP_ORIGIN?.trim();
  if (!configured) {
    return DEFAULT_MEMBER_WEBAPP_ORIGIN;
  }
  const origin = new URL(configured).origin;
  return forAnotherDevice && isLoopbackOrigin(origin)
    ? DEFAULT_MEMBER_WEBAPP_ORIGIN
    : origin;
}

export type SharedBoardLinkOptions = {
  /** The link is opened on another device, not on this machine. */
  forAnotherDevice?: boolean;
};

const PARAMS = {
  coordinator: "shared",
  owner: "owner",
  board: "board",
} as const;

/** The parameters a link names its board with: not a facade's to set. */
export const SHARED_LINK_PARAMS: readonly string[] = Object.values(PARAMS);

function sameAddress(a: string, b: string): boolean {
  const key = (url: string) => url.trim().replace(/\/+$/, "").toLowerCase();
  return key(a) === key(b);
}

export function createSharedBoardLink(
  link: SharedBoardLink,
  { forAnotherDevice = false }: SharedBoardLinkOptions = {},
): string {
  // Members use the website's registered sign-in origin. The coordinator URL
  // is only the board's destination; the local frontend and playground links
  // have their own LAN sharing path (see BoardLink and Dropitapp).
  return `${memberWebappOrigin(forAnotherDevice)}${CLOUD_PATH}${sharedBoardSearch(link)}`;
}

/** The query that names a shared board, as a location's `search`. */
export function sharedBoardSearch(link: SharedBoardLink): string {
  const query = new URLSearchParams({
    [PARAMS.coordinator]: link.coordinatorUrl,
    [PARAMS.owner]: link.owner,
    [PARAMS.board]: link.boardName,
  });
  return `?${query.toString()}`;
}

/** The board a location's query names, or null when it names none. */
export function readSharedBoardLink(search: string): SharedBoardLink | null {
  const query = new URLSearchParams(search);
  const coordinatorUrl = query.get(PARAMS.coordinator);
  const owner = query.get(PARAMS.owner);
  const boardName = query.get(PARAMS.board);
  if (!coordinatorUrl || !owner || !boardName) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(coordinatorUrl);
  } catch {
    return null;
  }
  // Anything else is not somewhere a coordinator is reached.
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return null;
  }
  return { coordinatorUrl, owner, boardName };
}

/** The coordinator the person keeps at this address, if they keep one. */
export function findKnownCoordinator(
  coordinators: CoordinatorDescriptor[],
  coordinatorUrl: string,
): CoordinatorDescriptor | undefined {
  return coordinators.find((kept) => sameAddress(kept.url, coordinatorUrl));
}

/** A name for a coordinator nobody named: the host it is on. */
export function coordinatorNameFor(coordinatorUrl: string): string {
  try {
    return new URL(coordinatorUrl).host;
  } catch {
    return coordinatorUrl;
  }
}

/** The bridge endpoint of a coordinator, from its base address. */
export function bridgeUrlFor(coordinatorUrl: string): string {
  return (
    coordinatorUrl
      .replace(/^http(s?):\/\//, "ws$1://")
      .replace(/\/coordinator\/?$/, "") + "/coordinator/bridge"
  );
}
