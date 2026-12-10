import { pool, query, withTransaction } from '../src/db/pool.js';
import { newId, utcNow } from '../src/lib/crypto.js';

interface P {
  id: string;
  tree_id: string;
  origin_tree_id: string | null;
  name: string;
  birth_year: number;
  birth_month: number | null;
  native_place: string;
}

const key = (p: P): string => `${p.name}|${p.birth_year}|${p.birth_month ?? ''}|${p.native_place}`;

/**
 * 给已经融合过的数据补身份档案。
 * 1) same_as_links 两端的两个人直接归入同一身份
 * 2) 对每对 tree_forks，把目标树里「来源=对方」的副本与对方树里的原创记录按字段匹配
 */
async function main(): Promise<void> {
  const persons = await query<P>(
    'SELECT id, tree_id, origin_tree_id, name, birth_year, birth_month, native_place FROM persons WHERE is_deleted = 0',
  );
  const byId = new Map(persons.map((p) => [p.id, p]));
  const identOf = new Map<string, string>();

  const links = await query<{ tree_id: string; local_person_id: string; target_tree_id: string; target_person_id: string }>(
    'SELECT tree_id, local_person_id, target_tree_id, target_person_id FROM same_as_links',
  );
  const forks = await query<{ target_tree_id: string; source_tree_id: string }>(
    'SELECT target_tree_id, source_tree_id FROM tree_forks',
  );

  const pairs: Array<[string, string]> = [];
  for (const l of links) pairs.push([l.local_person_id, l.target_person_id]);

  for (const f of forks) {
    const copies = persons.filter(
      (p) => p.tree_id === f.target_tree_id && p.origin_tree_id === f.source_tree_id,
    );
    const originals = persons.filter(
      (p) => p.tree_id === f.source_tree_id && (p.origin_tree_id ?? p.tree_id) === f.source_tree_id,
    );
    const originPool = new Map<string, P[]>();
    for (const o of originals) {
      const k = key(o);
      const arr = originPool.get(k) ?? [];
      arr.push(o);
      originPool.set(k, arr);
    }
    for (const c of copies) {
      const cands = originPool.get(key(c));
      const hit = cands?.find((o) => !identOf.has(o.id) && o.id !== c.id);
      if (hit) {
        pairs.push([c.id, hit.id]);
        identOf.set(hit.id, 'used');
      }
    }
  }

  let created = 0;
  let bound = 0;

  await withTransaction(async (conn) => {
    const identityOf = new Map<string, string>();

    const ensure = async (personId: string, identityId?: string): Promise<string> => {
      const existing = identityOf.get(personId);
      if (existing) return existing;
      let id = identityId;
      if (!id) {
        id = newId();
        await conn.query('INSERT INTO identities (id, created_at) VALUES (?, ?)', [id, utcNow()]);
        created += 1;
      }
      const p = byId.get(personId);
      await conn.query(
        `INSERT INTO identity_members (person_id, identity_id, tree_id, created_at)
         VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE identity_id = VALUES(identity_id)`,
        [personId, id, p?.tree_id ?? '', utcNow()],
      );
      identityOf.set(personId, id);
      bound += 1;
      return id;
    };

    for (const [a, b] of pairs) {
      if (!byId.has(a) || !byId.has(b)) continue;
      const ia = await ensure(a);
      await ensure(b, ia);
    }
  });

  console.log(`建立身份 ${created} 个，绑定人物 ${bound} 条`);
}

main().then(
  () => pool.end(),
  (e) => {
    console.error(e);
    return pool.end().then(() => process.exit(1));
  },
);
