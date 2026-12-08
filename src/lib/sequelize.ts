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
      // Opening a MySQL connection costs several network round trips. Keep
      // idle connections for a minute so a user clicking around reuses them
      // instead of reconnecting after every short pause.
      idle: 60000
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