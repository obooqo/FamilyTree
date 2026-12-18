import { query, queryOne, withTransaction, AppError } from '../db/pool.js';
import { verifyPassword } from '../lib/crypto.js';
import { deleteTreePhotos } from '../lib/photo-storage.js';
import { hit, retryAfterSeconds } from '../lib/rate-limit.js';

const CHUNK = 200;

function chunks<T>(arr: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += CHUNK) out.push(arr.slice(i, i + CHUNK));
  return out;
}

function ph(n: number): string {
  return new Array(n).fill('?').join(',');
}

/** 导出当前用户本人账号下的全部数据（JSON 结构，不含密码哈希等认证凭证） */
export async function exportAccountData(userId: string): Promise<Record<string, unknown>> {
  const user = await queryOne<{ id: string; email: string; display_name: string | null; created_at: string }>(
    'SELECT id, email, display_name, created_at FROM users WHERE id = ?',
    [userId],
  );
  if (!user) throw new AppError('NOT_FOUND', '账号不存在', 404);

  const consents = await query<Record<string, unknown>>(
    `SELECT terms_version, privacy_version, accepted_at, ip
       FROM user_consents WHERE user_id = ? ORDER BY accepted_at ASC`,
    [userId],
  );
  const trees = await query<Record<string, unknown>>(
    'SELECT * FROM trees WHERE owner_id = ? ORDER BY created_at ASC',
    [userId],
  );

  const exportedTrees: Array<Record<string, unknown>> = [];
  for (const tree of trees) {
    const treeId = String(tree.id);
    const persons = await query<Record<string, unknown>>(
      `SELECT id, tree_id, origin_tree_id, name, birth_year, birth_month, native_place, gender,
              email, phone, address, note, bio, is_alive, source, is_deleted, photo_key, created_at, updated_at
         FROM persons WHERE tree_id = ? ORDER BY created_at ASC`,
      [treeId],
    );
    const relations = await query<Record<string, unknown>>(
      `SELECT id, tree_id, a_id, b_id, kind, note, is_deleted
         FROM relations WHERE tree_id = ? ORDER BY id ASC`,
      [treeId],
    );
    const spouseRows = await query<Record<string, unknown>>(
      `SELECT ps.person_id, ps.sort_order, ps.is_deleted AS link_deleted,
              s.id AS spouse_id, s.name, s.birth_year, s.native_place, s.gender, s.is_deleted
         FROM person_spouses ps
         JOIN spouses s ON s.id = ps.spouse_id
         JOIN persons p ON p.id = ps.person_id
        WHERE p.tree_id = ?
        ORDER BY ps.person_id ASC, ps.sort_order ASC`,
      [treeId],
    );
    const shares = await query<Record<string, unknown>>(
      `SELECT id, created_at, expires_at, revoked_at FROM tree_shares WHERE tree_id = ?`,
      [treeId],
    );
    exportedTrees.push({
      tree,
      persons: persons.map(({ photo_key, ...rest }) => ({ ...rest, hasPhoto: !!photo_key })),
      relations,
      spouses: spouseRows,
      shares,
    });
  }

  const messages = await query<Record<string, unknown>>(
    `SELECT id, candidate_id, body, created_at, read_at
       FROM messages WHERE sender_id = ? ORDER BY created_at ASC`,
    [userId],
  );

  return {
    format: 'familytree-account-export-v1',
    exportedAt: new Date().toISOString(),
    user: {
      id: user.id,
      email: user.email,
      displayName: user.display_name,
      createdAt: user.created_at,
    },
    consents,
    trees: exportedTrees,
    sentMessages: messages,
  };
}

/**
 * 注销账号：验证密码与确认词后，删除本人名下所有族谱、人物、关系、头像、分享、匹配、关联及账号。
 * 融合到他人树里的副本归对方所有，不在此删除。整个数据库清理在同一事务内完成，文件在提交后删。
 */
export async function deleteAccount(
  userId: string,
  rawPassword: string,
  confirmText: string,
): Promise<{ ok: true; deletedTrees: number; deletedPersons: number }> {
  if (!hit(`account:delete:${userId}`, 5, 10 * 60_000)) {
    const s = retryAfterSeconds(`account:delete:${userId}`);
    throw new AppError('RATE_LIMITED', `操作太频繁，请 ${Math.ceil(s / 60)} 分钟后再试`, 429);
  }
  if (confirmText !== '注销账号') {
    throw new AppError('CONFIRM_REQUIRED', '请输入“注销账号”以确认操作', 400);
  }

  const credential = await queryOne<{ id: string; email: string; password_hash: string | null }>(
    'SELECT id, email, password_hash FROM users WHERE id = ?',
    [userId],
  );
  if (!credential) throw new AppError('NOT_FOUND', '账号不存在', 404);
  if (credential.password_hash && !verifyPassword(rawPassword ?? '', credential.password_hash)) {
    throw new AppError('INVALID_CREDENTIALS', '密码不正确', 400);
  }

  const treeRows = await query<{ id: string }>('SELECT id FROM trees WHERE owner_id = ?', [userId]);
  const treeIds = treeRows.map((r) => r.id);
  const personRows = treeIds.length
    ? await query<{ id: string }>(
        `SELECT id FROM persons WHERE tree_id IN (${ph(treeIds.length)})`,
        treeIds,
      )
    : [];
  const personIds = personRows.map((r) => r.id);

  // 涉及本人人物的匹配候选
  const candidateSet = new Set<string>();
  for (const part of chunks(personIds)) {
    const rows = await query<{ id: string }>(
      `SELECT id FROM candidates WHERE person_a_id IN (${ph(part.length)}) OR person_b_id IN (${ph(part.length)})`,
      [...part, ...part],
    );
    for (const r of rows) candidateSet.add(r.id);
  }
  const candidateIds = [...candidateSet];

  // 涉及本人族谱的关联
  const linkSet = new Set<string>();
  for (const part of chunks(treeIds)) {
    const rows = await query<{ id: string }>(
      `SELECT id FROM tree_links WHERE tree_a IN (${ph(part.length)}) OR tree_b IN (${ph(part.length)})`,
      [...part, ...part],
    );
    for (const r of rows) linkSet.add(r.id);
  }
  const linkIds = [...linkSet];

  // 配偶属性关联的 spouse_id
  const spouseIdSet = new Set<string>();
  for (const part of chunks(personIds)) {
    const rows = await query<{ spouse_id: string }>(
      `SELECT spouse_id FROM person_spouses WHERE person_id IN (${ph(part.length)})`,
      part,
    );
    for (const r of rows) spouseIdSet.add(r.spouse_id);
  }
  const spouseIds = [...spouseIdSet];

  // 记录将要删除的成员对应的身份，事务后清理孤儿身份
  const touchedIdentityIds = new Set<string>();
  for (const part of chunks(personIds)) {
    const rows = await query<{ identity_id: string }>(
      `SELECT identity_id FROM identity_members WHERE person_id IN (${ph(part.length)})`,
      part,
    );
    for (const r of rows) touchedIdentityIds.add(r.identity_id);
  }

  await withTransaction(async (conn) => {
    const run = async (sql: string, params: unknown[] = []): Promise<number> => {
      const [res] = await conn.query(sql, params);
      return (res as { affectedRows?: number }).affectedRows ?? 0;
    };
    const delBy = async (table: string, column: string, values: string[]): Promise<void> => {
      for (const part of chunks(values)) {
        await run(`DELETE FROM ${table} WHERE ${column} IN (${ph(part.length)})`, part);
      }
    };

    // 1) 候选、消息、双方确认
    await delBy('messages', 'candidate_id', candidateIds);
    await delBy('candidate_consents', 'candidate_id', candidateIds);
    await delBy('candidates', 'id', candidateIds);
    await run('DELETE FROM candidate_consents WHERE user_id = ?', [userId]);
    await run('DELETE FROM messages WHERE sender_id = ?', [userId]);

    // 2) 匹配记录、分享、融合与长效关联
    await run('DELETE FROM match_runs WHERE user_id = ?', [userId]);
    await delBy('match_runs', 'tree_id', treeIds);
    await run('DELETE FROM tree_shares WHERE created_by = ?', [userId]);
    await delBy('tree_shares', 'tree_id', treeIds);
    await delBy('tree_link_events', 'link_id', linkIds);
    await delBy('tree_link_events', 'from_tree_id', treeIds);
    await delBy('tree_link_events', 'to_tree_id', treeIds);
    await delBy('tree_link_events', 'person_id', personIds);
    await delBy('tree_link_events', 'peer_person_id', personIds);
    await delBy('tree_links', 'id', linkIds);
    await delBy('tree_forks', 'target_tree_id', treeIds);
    await delBy('tree_forks', 'source_tree_id', treeIds);
    await delBy('same_as_links', 'tree_id', treeIds);
    await delBy('same_as_links', 'target_tree_id', treeIds);
    await delBy('same_as_links', 'local_person_id', personIds);
    await delBy('same_as_links', 'target_person_id', personIds);

    // 3) 族谱内容：变更留痕、关系、配偶、分块索引、派生分量、身份
    await run('DELETE FROM person_changes WHERE actor_id = ?', [userId]);
    await delBy('person_changes', 'tree_id', treeIds);
    await delBy('person_changes', 'person_id', personIds);
    await delBy('relations', 'tree_id', treeIds);
    await delBy('person_spouses', 'person_id', personIds);
    // 只删除不再被任何人物引用的配偶属性
    const remainingRefs = new Set<string>();
    for (const part of chunks(spouseIds)) {
      const [rows] = (await conn.query(
        `SELECT DISTINCT spouse_id FROM person_spouses WHERE spouse_id IN (${ph(part.length)})`,
        part,
      )) as unknown as [{ spouse_id: string }[], unknown];
      for (const r of rows) remainingRefs.add(r.spouse_id);
    }
    const orphanSpouses = spouseIds.filter((id) => !remainingRefs.has(id));
    await delBy('spouses', 'id', orphanSpouses);
    await delBy('block_keys', 'person_id', personIds);
    await delBy('components', 'person_id', personIds);
    await delBy('identity_members', 'person_id', personIds);
    await delBy('identity_members', 'tree_id', treeIds);
    for (const identityId of touchedIdentityIds) {
      const [rows] = (await conn.query(
        'SELECT COUNT(*) AS c FROM identity_members WHERE identity_id = ?',
        [identityId],
      )) as unknown as [{ c: number }[], unknown];
      if (Number(rows[0]?.c ?? 0) === 0) {
        await run('DELETE FROM identities WHERE id = ?', [identityId]);
      }
    }

    // 4) 人物、族谱、账号凭证与同意记录
    await delBy('persons', 'tree_id', treeIds);
    await run('DELETE FROM trees WHERE owner_id = ?', [userId]);
    await run('DELETE FROM user_consents WHERE user_id = ?', [userId]);
    await run('DELETE FROM login_tokens WHERE email = ?', [credential.email]);
    await run('DELETE FROM users WHERE id = ?', [userId]);
  });

  // DB 提交成功后再删除头像文件目录（尽力而为，失败不影响注销结果）
  for (const treeId of treeIds) {
    await deleteTreePhotos(treeId);
  }

  return { ok: true, deletedTrees: treeIds.length, deletedPersons: personIds.length };
}

/** 生成导出下载文件名：familytree-export-YYYYMMDD.json */
export function exportFileName(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `familytree-export-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}.json`;
}