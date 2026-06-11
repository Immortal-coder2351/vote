#!/usr/bin/env node

/**
 * Database Migration Runner
 * 
 * Simple script to run PostgreSQL migrations in order.
 * Usage: node migrations/migrate.js [up|verify]
 */

const fs = require('fs');
const path = require('path');
const { Client } = require('pg');

// Database configuration from environment variables
const config = {
  host: process.env.DB_HOST || 'localhost',
  port: process.env.DB_PORT || 5432,
  database: process.env.DB_NAME || 'voting_system',
  user: process.env.DB_USER || 'postgres',
  password: process.env.DB_PASSWORD || 'postgres',
};

// ANSI color codes for terminal output
const colors = {
  reset: '\x1b[0m',
  green: '\x1b[32m',
  red: '\x1b[31m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  gray: '\x1b[90m',
};

function log(message, color = 'reset') {
  console.log(`${colors[color]}${message}${colors.reset}`);
}

async function runMigrations() {
  const client = new Client(config);
  
  try {
    log('\n🚀 Connecting to database...', 'blue');
    await client.connect();
    log(`✓ Connected to ${config.database}@${config.host}`, 'green');

    // Get all migration files
    const migrationsDir = __dirname;
    const files = fs
      .readdirSync(migrationsDir)
      .filter(f => f.endsWith('.sql') && !f.includes('README'))
      .sort();

    if (files.length === 0) {
      log('⚠ No migration files found', 'yellow');
      return;
    }

    log(`\n📋 Found ${files.length} migration files\n`, 'blue');

    // Run each migration
    for (const file of files) {
      const filePath = path.join(migrationsDir, file);
      const sql = fs.readFileSync(filePath, 'utf8');
      
      log(`⚙  Running: ${file}`, 'gray');
      
      try {
        await client.query(sql);
        log(`✓ Success: ${file}`, 'green');
      } catch (error) {
        log(`✗ Failed: ${file}`, 'red');
        log(`   Error: ${error.message}`, 'red');
        throw error;
      }
    }

    log('\n✅ All migrations completed successfully!\n', 'green');

  } catch (error) {
    log('\n❌ Migration failed:', 'red');
    log(error.message, 'red');
    process.exit(1);
  } finally {
    await client.end();
  }
}

async function verifySchema() {
  const client = new Client(config);
  
  try {
    log('\n🔍 Verifying database schema...', 'blue');
    await client.connect();

    // Check tables
    const tablesResult = await client.query(`
      SELECT tablename 
      FROM pg_tables 
      WHERE schemaname = 'public' 
      ORDER BY tablename
    `);
    
    log('\n📊 Tables:', 'blue');
    tablesResult.rows.forEach(row => {
      log(`   • ${row.tablename}`, 'gray');
    });

    // Check partitions
    const partitionsResult = await client.query(`
      SELECT tablename 
      FROM pg_tables 
      WHERE schemaname = 'public' 
        AND tablename LIKE 'audit_logs_%'
      ORDER BY tablename
    `);
    
    log('\n🗂  Audit Log Partitions:', 'blue');
    partitionsResult.rows.forEach(row => {
      log(`   • ${row.tablename}`, 'gray');
    });

    // Check indexes
    const indexesResult = await client.query(`
      SELECT tablename, COUNT(*) as index_count
      FROM pg_indexes 
      WHERE schemaname = 'public'
      GROUP BY tablename
      ORDER BY tablename
    `);
    
    log('\n🔖 Indexes per Table:', 'blue');
    indexesResult.rows.forEach(row => {
      log(`   • ${row.tablename}: ${row.index_count} indexes`, 'gray');
    });

    log('\n✅ Schema verification complete!\n', 'green');

  } catch (error) {
    log('\n❌ Verification failed:', 'red');
    log(error.message, 'red');
    process.exit(1);
  } finally {
    await client.end();
  }
}

// Main execution
const command = process.argv[2] || 'up';

if (command === 'up') {
  runMigrations();
} else if (command === 'verify') {
  verifySchema();
} else {
  log('Usage: node migrate.js [up|verify]', 'yellow');
  log('  up     - Run all migrations', 'gray');
  log('  verify - Verify schema after migrations', 'gray');
  process.exit(1);
}
