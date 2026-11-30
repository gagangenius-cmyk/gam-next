import { Sequelize } from 'sequelize';
import dotenv from 'dotenv';
import mysql from 'mysql2';

// Load environment variables
dotenv.config();

// Create Sequelize instance.
// The database is remote (~100ms per round trip, several times that to open a
// connection), so keep connections alive between requests and allow enough of
// them for queries to run in parallel. DB_POOL_MAX caps it per server process -
// keep (processes x DB_POOL_MAX) well under the MySQL max_connections.
const createSequelize = () => new Sequelize(
  process.env.DATABASE_URL || 'mysql://root:@localhost:3306/dmconsultant_mydmcons_dm',
  {
    dialect: 'mysql',
    dialectModule: mysql,
    // Printing every statement slows each request; opt in with DB_LOG=true.
    logging: process.env.DB_LOG === 'true' ? console.log : false,
    pool: {
      max: Number(process.env.DB_POOL_MAX) || 10,
      min: 1,
      acquire: 30000,
      idle: 300000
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

// Reuse one instance across dev hot reloads, otherwise every reload leaves
// another pool of open connections behind.
const globalForSequelize = globalThis as unknown as { __sequelize?: Sequelize };
const sequelize = globalForSequelize.__sequelize ?? createSequelize();
if (process.env.NODE_ENV !== 'production') globalForSequelize.__sequelize = sequelize;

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