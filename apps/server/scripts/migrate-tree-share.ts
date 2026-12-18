/**
 * 迁移：新增 tree_shares（只读分享链接）表。幂等，可重复执行。
 */
import { execute, pool } from '../src/db/pool.js';

async function main(): Promise<void> {
  await execute(`
    CREATE TABLE IF NOT EXISTS tree_shares (
      id         CHAR(36)     NOT NULL,
      tree_id    CHAR(36)     NOT NULL,
      token      CHAR(43)     NOT NULL,
      created_by CHAR(36)     NOT NULL,
      created_at DATETIME     NOT NULL,
      expires_at DATETIME     NULL,
      revoked_at DATETIME     NULL,
      PRIMARY KEY (id),
      UNIQUE KEY uk_tree_shares_token (token),
      KEY idx_tree_shares_tree (tree_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8
  `);
  console.log('tree_shares 表就绪');
}

main()
  .catch((e) => {
    console.error('迁移失败：', e);
    process.exitCode = 1;
  })
  .finally(() => pool.end());