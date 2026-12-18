import { pool } from '../src/db/pool.js';
import { requestMagicLink } from '../src/services/auth-service.js';

const email = process.argv[2] ?? 'wangzhi@demo.local';

requestMagicLink(email, true)
  .then((r) => {
    console.log(r.devLink ?? '(no dev link)');
  })
  .finally(() => pool.end());
