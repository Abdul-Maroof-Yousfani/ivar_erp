require('dotenv').config();
const crypto = require('crypto');
const { Pool } = require('pg');

function decrypt(enc, key) {
  const k = Buffer.from(key.slice(0, 32), 'utf8');
  const [iv, tag, data] = enc.split(':');
  const d = crypto.createDecipheriv('aes-256-gcm', k, Buffer.from(iv, 'hex'));
  d.setAuthTag(Buffer.from(tag, 'hex'));
  return d.update(data, 'hex', 'utf8') + d.final('utf8');
}

(async () => {
  const master = new Pool({ connectionString: process.env.DATABASE_URL_MANAGEMENT });

  try {
    const r = await master.query(
      'SELECT id,name,code,"dbUrl","dbUser","dbPassword","dbHost","dbPort","dbName" FROM "Company" WHERE status=$1 ORDER BY "createdAt" ASC',
      ['active']
    );

    if (!r.rows.length) throw Error('No active company found');

    for (const c of r.rows) {
      let url = c.dbUrl;

      if (c.dbPassword && process.env.MASTER_ENCRYPTION_KEY) {
        try {
          url = 'postgresql://' + encodeURIComponent(c.dbUser || '') + ':' +
            encodeURIComponent(decrypt(c.dbPassword, process.env.MASTER_ENCRYPTION_KEY)) +
            '@' + (c.dbHost || 'localhost') + ':' + (c.dbPort || 5432) +
            '/' + c.dbName + '?schema=public';
        } catch (e) {
          console.error('Decrypt failed:', c.name);
          continue;
        }
      }

      const db = new Pool({ connectionString: url });

      try {
        const cat = await db.query(
          `SELECT id,name FROM "Category"
           WHERE "isDeleted"=false
           AND LOWER(TRIM(name)) IN ('accessories','accessory')
           ORDER BY ("parentId" IS NULL) DESC,"createdAt" ASC LIMIT 1`
        );

        const div = await db.query(
          `SELECT id FROM "Division"
           WHERE "isDeleted"=false
           AND LOWER(TRIM(name)) IN ('accessories','accessory')`
        );

        if (!cat.rows.length || !div.rows.length) {
          console.log('SKIPPED:', c.name);
          continue;
        }

        await db.query('BEGIN');

        try {
          const u = await db.query(
            `UPDATE "Item"
             SET "categoryId"=$1,"updatedAt"=NOW()
             WHERE "divisionId"=ANY($2::text[])
             AND ("categoryId" IS NULL OR "categoryId"<>$1)`,
            [cat.rows[0].id, div.rows.map(x => x.id)]
          );

          await db.query('COMMIT');
          console.log('COMPANY:', c.name, 'UPDATED ROWS:', u.rowCount);
        } catch (e) {
          await db.query('ROLLBACK');
          throw e;
        }
      } finally {
        await db.end();
      }
    }
  } finally {
    await master.end();
  }
})().catch(e => {
  console.error('ERR:', e);
  process.exit(1);
});
