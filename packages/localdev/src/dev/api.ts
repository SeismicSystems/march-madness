import type { EntryIndex } from "@march-madness/client";
import { node, type Session } from "./chain";
import { entrants, info, replay } from "./tournament";

// Read-only subset of the indexer API for a small local chain. No Redis or live feed.
export async function localApi(session: Session, path: string) {
  const { mm, groups, mirror, state } = session;
  if (path === "/tournament-status")
    return replay(state.rounds ?? 0, await mm.read.results());
  if (path === "/stats") {
    const { count, scored } = await info(session);
    return { total_entries: count, scored: Number(scored) };
  }
  if (path === "/entries") {
    const { phase } = await info(session);
    const entries: EntryIndex = {};
    await Promise.all(
      [...(await entrants(session))].map(async ([address, blockNumber]) => {
        const { timestamp } = await node.getBlock({ blockNumber });
        entries[address] = {
          name: (await mm.read.tags([address])) || undefined,
          updated: { block: Number(blockNumber), ts: Number(timestamp) },
          bracket:
            phase === "open" ? undefined : await mm.read.getBracket([address]),
        };
      }),
    );
    return entries;
  }
  const address = path.match(/^\/address\/(0x[\da-f]{40})\/groups$/i)?.[1];
  const slug = path.match(/^\/groups\/([^/]+)(\/members)?$/);
  if (address || slug || path === "/groups") {
    const list = [];
    const end = await groups.read.nextGroupId();
    for (let id = 1; id < end; id++) {
      const g = await groups.read.getGroup([id]);
      if (slug && g.slug !== slug[1]) continue;
      const record = {
        id: String(id),
        slug: g.slug,
        display_name: g.displayName,
        creator: g.creator,
        has_password: g.hasPassword,
        member_count: g.entryCount,
        entry_fee: String(g.entryFee),
      };
      if (slug || address) {
        const members = (await groups.read.getMembers([id])).map((m) =>
          m.addr.toLowerCase(),
        );
        if (slug) return slug[2] ? members : record;
        if (!members.includes(address!.toLowerCase())) continue;
      }
      list.push(record);
    }
    return slug ? null : list;
  }
  const pool = path.match(/^\/mirrors\/id\/(\d+)(\/entries)?$/);
  if (pool) {
    const id = BigInt(pool[1]);
    if (id < 1n || id >= (await mirror.read.nextMirrorId())) return null;
    if (pool[2]) return mirror.read.getEntries([id]);
    const g = await mirror.read.getMirror([id]);
    return {
      id: pool[1],
      slug: g.slug,
      display_name: g.displayName,
      admin: g.admin,
      entry_count: Number(await mirror.read.getEntryCount([id])),
    };
  }
  return null;
}
