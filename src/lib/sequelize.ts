import { Sequelize } from 'sequelize';
import dotenv from 'dotenv';
import mysql from 'mysql2';

// Load environment variables
dotenv.config();

// Create Sequelize instance
const sequelize = new Sequelize(
  process.env.DATABASE_URL || 'mysql://root:@localhost:3306/dmconsultant_mydmcons_dm',
  {
    dialect: 'mysql',
    dialectModule: mysql,
    logging: process.env.NODE_ENV === 'development' ? console.log : false,
    pool: {
      max: 5,
      min: 0,
      acquire: 30000,
      idle: 10000
    },
    // On Vercel a function instance is frozen between requests, so the pool's
    // idle timer never runs and every frozen instance keeps its connections
    // open until MySQL's wait_timeout (hours by default). With many instances
    // that exhausted max_connections ("Too many connections"). A short
    // per-session wait_timeout makes MySQL itself close abandoned sockets.
    hooks: {
      afterConnect: (connection: unknown) =>
        new Promise<void>((resolve, reject) => {
          (connection as mysql.Connection).query('SET SESSION wait_timeout = 90, SESSION interactive_timeout = 90', (err) =>
            err ? reject(err) : resolve()
          );
        }),
    },
    // A thawed instance may hold a socket MySQL already closed; retry once on a fresh one.
    retry: {
      match: [/ECONNRESET/, /PROTOCOL_CONNECTION_LOST/, /EPIPE/, /Connection lost/i, /closed state/i],
      max: 2,
    },
    define: {
      timestamps: false,
      freezeTableName: true,
    },
    dialectOptions: {
      dateStrings: true,
      typeCast: true,
    },
  }
);

// Test the connection
const connectDB = async () => {
  try {
    await sequelize.authenticate();
    console.log('✅ Database connected successfully with Sequelize');
    // The CrmMessageTemplates model selects the scope columns on every query, so
    // they must exist before any broadcast route touches the table. Memoized and
    // non-fatal (e.g. the table may not exist yet on a fresh DB).
    try {
      await (await import('./ensureTemplateScopeColumns')).ensureTemplateScopeColumns();
    } catch (scopeError) {
      console.warn('Template scope columns not ensured:', (scopeError as Error).message);
    }
  } catch (error) {
    console.error('❌ Unable to connect to the database:', error);
    process.exit(1);
  }
};

export { sequelize, connectDB };