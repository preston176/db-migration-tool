import pg from 'pg';
import inquirer from 'inquirer';
import chalk from 'chalk';
import ora from 'ora';

import dotenv from 'dotenv';

dotenv.config();

const { Pool } = pg;

class DatabaseMigrator {
  constructor(sourceUrl, targetUrl) {
    this.sourceUrl = sourceUrl;
    this.targetUrl = targetUrl;
    this.sourcePool = null;
    this.targetPool = null;
    this.batchSize = 1000; // Rows per batch
  }

  async validateConnections() {
    const spinner = ora('Validating database connections...').start();

    try {
      // Test source connection
      spinner.text = 'Connecting to source database...';
      this.sourcePool = new Pool({ connectionString: this.sourceUrl });
      const sourceTest = await this.sourcePool.query('SELECT NOW()');
      spinner.succeed(chalk.green('✓ Source database connected'));

      // Test target connection
      spinner.start('Connecting to target database...');
      this.targetPool = new Pool({ connectionString: this.targetUrl });
      const targetTest = await this.targetPool.query('SELECT NOW()');
      spinner.succeed(chalk.green('✓ Target database connected'));

      return true;
    } catch (error) {
      spinner.fail(chalk.red('✗ Connection failed'));
      console.error(chalk.red(`Error: ${error.message}`));
      return false;
    }
  }

  async getTablesList() {
    const query = `
      SELECT table_name
      FROM information_schema.tables
      WHERE table_schema = 'public'
      AND table_type = 'BASE TABLE'
      ORDER BY table_name;
    `;
    const result = await this.sourcePool.query(query);
    return result.rows.map(row => row.table_name);
  }

  async getTableInfo(tableName) {
    const countQuery = `SELECT COUNT(*) as count FROM "${tableName}"`;
    const result = await this.sourcePool.query(countQuery);
    return {
      name: tableName,
      rowCount: parseInt(result.rows[0].count)
    };
  }

  async getTableSchema(tableName) {
    const query = `
      SELECT column_name, data_type, character_maximum_length, is_nullable
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = $1
      ORDER BY ordinal_position;
    `;
    const result = await this.sourcePool.query(query, [tableName]);
    return result.rows;
  }

  async tableExistsInTarget(tableName) {
    try {
      const query = `
        SELECT EXISTS (
          SELECT FROM information_schema.tables
          WHERE table_schema = 'public'
          AND table_name = $1
        );
      `;
      const result = await this.targetPool.query(query, [tableName]);
      return result.rows[0].exists;
    } catch (error) {
      return false;
    }
  }

  async createTableInTarget(tableName) {
    const spinner = ora(`Creating table "${tableName}" in target database...`).start();

    try {
      // Get column definitions from source
      const columnsQuery = `
        SELECT
          column_name,
          data_type,
          udt_name,
          character_maximum_length,
          numeric_precision,
          numeric_scale,
          is_nullable,
          column_default
        FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = $1
        ORDER BY ordinal_position;
      `;
      const columnsResult = await this.sourcePool.query(columnsQuery, [tableName]);

      if (columnsResult.rows.length === 0) {
        spinner.fail(chalk.red(`✗ No columns found for "${tableName}"`));
        return false;
      }

      // Build column definitions
      const columnDefs = columnsResult.rows.map(col => {
        let dataType = col.data_type;

        // Handle ARRAY types
        if (col.data_type === 'ARRAY') {
          // Extract base type from udt_name (e.g., _text -> text, _int4 -> integer)
          let baseType = col.udt_name;
          if (baseType.startsWith('_')) {
            baseType = baseType.substring(1);
          }
          // Map PostgreSQL internal types to standard types
          const typeMap = {
            'int4': 'integer',
            'int8': 'bigint',
            'int2': 'smallint',
            'float4': 'real',
            'float8': 'double precision',
            'bool': 'boolean',
            'varchar': 'character varying',
            'bpchar': 'character'
          };
          baseType = typeMap[baseType] || baseType;
          dataType = `${baseType}[]`;
        }

        let def = `"${col.column_name}" ${dataType}`;

        // Add length for character types
        if (col.character_maximum_length && !dataType.includes('[]')) {
          def += `(${col.character_maximum_length})`;
        }

        // Add precision/scale for numeric types
        if (col.numeric_precision && col.data_type.includes('numeric') && !dataType.includes('[]')) {
          if (col.numeric_scale) {
            def += `(${col.numeric_precision},${col.numeric_scale})`;
          } else {
            def += `(${col.numeric_precision})`;
          }
        }

        // Add NOT NULL constraint
        if (col.is_nullable === 'NO') {
          def += ' NOT NULL';
        }

        // Add default value if exists
        if (col.column_default) {
          def += ` DEFAULT ${col.column_default}`;
        }

        return def;
      });

      // Create the table
      const createTableSQL = `CREATE TABLE "${tableName}" (${columnDefs.join(', ')})`;
      await this.targetPool.query(createTableSQL);

      spinner.succeed(chalk.green(`✓ Created table "${tableName}" in target database`));
      console.log(chalk.yellow(`  ⚠ Note: Indexes, constraints, and foreign keys are not copied. You may need to add them manually.`));
      return true;

    } catch (error) {
      spinner.fail(chalk.red(`✗ Failed to create table "${tableName}"`));
      console.error(chalk.red(error.message));
      return false;
    }
  }

  async compareSchemas(tableName) {
    const spinner = ora(`Comparing schema for table "${tableName}"...`).start();

    try {
      const sourceQuery = `
        SELECT column_name, data_type, is_nullable
        FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = $1
        ORDER BY ordinal_position;
      `;

      const sourceResult = await this.sourcePool.query(sourceQuery, [tableName]);
      const targetResult = await this.targetPool.query(sourceQuery, [tableName]);

      const sourceColumns = sourceResult.rows.map(r => `${r.column_name}:${r.data_type}`).sort();
      const targetColumns = targetResult.rows.map(r => `${r.column_name}:${r.data_type}`).sort();

      const schemasMatch = JSON.stringify(sourceColumns) === JSON.stringify(targetColumns);

      if (schemasMatch) {
        spinner.succeed(chalk.green(`✓ Schema matches for "${tableName}"`));
      } else {
        spinner.warn(chalk.yellow(`⚠ Schema mismatch for "${tableName}"`));
        console.log(chalk.yellow('Source columns:'), sourceColumns);
        console.log(chalk.yellow('Target columns:'), targetColumns);
      }

      return schemasMatch;
    } catch (error) {
      spinner.fail(chalk.red(`✗ Error comparing schema for "${tableName}"`));
      console.error(chalk.red(error.message));
      return false;
    }
  }

  async migrateTable(tableName, options = {}) {
    const { dryRun = false, clearTarget = false } = options;

    // Check if table exists in target, create if it doesn't
    const tableExists = await this.tableExistsInTarget(tableName);
    if (!tableExists) {
      if (dryRun) {
        console.log(chalk.blue(`[DRY RUN] Would create table "${tableName}" in target database`));
      } else {
        const created = await this.createTableInTarget(tableName);
        if (!created) {
          return { success: false, error: 'Failed to create table in target database' };
        }
      }
    }

    const info = await this.getTableInfo(tableName);
    const totalRows = info.rowCount;

    if (totalRows === 0) {
      console.log(chalk.yellow(`⚠ Table "${tableName}" is empty, skipping...`));
      return { success: true, rowsMigrated: 0 };
    }

    const spinner = ora(`Migrating table "${tableName}" (${totalRows} rows)...`).start();

    try {
      // Clear target table if requested
      if (clearTarget && !dryRun) {
        await this.targetPool.query(`TRUNCATE TABLE "${tableName}" CASCADE`);
        spinner.text = `Cleared target table "${tableName}"`;
      }

      if (dryRun) {
        spinner.succeed(chalk.blue(`[DRY RUN] Would migrate ${totalRows} rows from "${tableName}"`));
        return { success: true, rowsMigrated: 0 };
      }

      let offset = 0;
      let totalMigrated = 0;

      while (offset < totalRows) {
        // Fetch batch from source
        const selectQuery = `SELECT * FROM "${tableName}" LIMIT $1 OFFSET $2`;
        const sourceData = await this.sourcePool.query(selectQuery, [this.batchSize, offset]);

        if (sourceData.rows.length === 0) break;

        // Get column names from first row
        const columns = Object.keys(sourceData.rows[0]);
        const columnNames = columns.map(col => `"${col}"`).join(', ');

        // Build insert query with parameterized values
        const values = sourceData.rows.map((row, rowIndex) => {
          const rowValues = columns.map((col, colIndex) => {
            const paramIndex = rowIndex * columns.length + colIndex + 1;
            return `$${paramIndex}`;
          });
          return `(${rowValues.join(', ')})`;
        }).join(', ');

        const insertQuery = `INSERT INTO "${tableName}" (${columnNames}) VALUES ${values}`;

        // Flatten all values for parameterized query
        const allValues = sourceData.rows.flatMap(row => columns.map(col => row[col]));

        // Insert batch into target
        await this.targetPool.query(insertQuery, allValues);

        totalMigrated += sourceData.rows.length;
        offset += this.batchSize;

        const progress = ((offset / totalRows) * 100).toFixed(1);
        spinner.text = `Migrating "${tableName}": ${totalMigrated}/${totalRows} rows (${progress}%)`;
      }

      spinner.succeed(chalk.green(`✓ Migrated ${totalMigrated} rows from "${tableName}"`));
      return { success: true, rowsMigrated: totalMigrated };

    } catch (error) {
      spinner.fail(chalk.red(`✗ Failed to migrate "${tableName}"`));
      console.error(chalk.red(error.message));
      return { success: false, error: error.message };
    }
  }

  async verifyTableData(tableName) {
    const spinner = ora(`Verifying data for table "${tableName}"...`).start();

    try {
      const countQuery = `SELECT COUNT(*) as count FROM "${tableName}"`;
      const sourceResult = await this.sourcePool.query(countQuery);
      const targetResult = await this.targetPool.query(countQuery);

      const sourceCount = parseInt(sourceResult.rows[0].count);
      const targetCount = parseInt(targetResult.rows[0].count);

      if (sourceCount === targetCount) {
        spinner.succeed(chalk.green(`✓ Row counts match for "${tableName}": ${sourceCount} rows`));
        return true;
      } else {
        spinner.fail(chalk.red(`✗ Row count mismatch for "${tableName}"`));
        console.log(chalk.red(`  Source: ${sourceCount} rows`));
        console.log(chalk.red(`  Target: ${targetCount} rows`));
        return false;
      }
    } catch (error) {
      spinner.fail(chalk.red(`✗ Error verifying "${tableName}"`));
      console.error(chalk.red(error.message));
      return false;
    }
  }

  async showDatabaseInfo() {
    console.log(chalk.cyan('\n=== Database Information ===\n'));

    const sourceSpinner = ora('Fetching source database info...').start();
    const tables = await this.getTablesList();
    sourceSpinner.succeed(chalk.green(`Source database has ${tables.length} tables`));

    console.log(chalk.cyan('\nTables:'));
    for (const table of tables) {
      const info = await this.getTableInfo(table);
      console.log(`  • ${chalk.white(table)}: ${chalk.yellow(info.rowCount)} rows`);
    }
    console.log();
  }

  async close() {
    if (this.sourcePool) await this.sourcePool.end();
    if (this.targetPool) await this.targetPool.end();
  }
}

async function showMenu(migrator) {
  const tables = await migrator.getTablesList();

  const { action } = await inquirer.prompt([
    {
      type: 'list',
      name: 'action',
      message: 'What would you like to do?',
      choices: [
        { name: '📊 Show database information', value: 'info' },
        { name: '🔍 Compare table schemas', value: 'compare' },
        { name: '🧪 Dry run migration (preview)', value: 'dryrun' },
        { name: '📦 Migrate single table', value: 'single' },
        { name: '📦📦 Migrate all tables', value: 'all' },
        { name: '✅ Verify migrated data', value: 'verify' },
        { name: '🚪 Exit', value: 'exit' }
      ]
    }
  ]);

  switch (action) {
    case 'info':
      await migrator.showDatabaseInfo();
      return true;

    case 'compare':
      const { compareTable } = await inquirer.prompt([
        {
          type: 'list',
          name: 'compareTable',
          message: 'Select table to compare:',
          choices: tables
        }
      ]);
      await migrator.compareSchemas(compareTable);
      return true;

    case 'dryrun':
      const { dryRunTable } = await inquirer.prompt([
        {
          type: 'list',
          name: 'dryRunTable',
          message: 'Select table for dry run:',
          choices: ['All tables', ...tables]
        }
      ]);

      if (dryRunTable === 'All tables') {
        for (const table of tables) {
          await migrator.migrateTable(table, { dryRun: true });
        }
      } else {
        await migrator.migrateTable(dryRunTable, { dryRun: true });
      }
      return true;

    case 'single':
      const { tableName, clearTarget } = await inquirer.prompt([
        {
          type: 'list',
          name: 'tableName',
          message: 'Select table to migrate:',
          choices: tables
        },
        {
          type: 'confirm',
          name: 'clearTarget',
          message: 'Clear target table before migration?',
          default: false
        }
      ]);

      await migrator.migrateTable(tableName, { clearTarget });
      return true;

    case 'all':
      const { confirmAll, clearAllTargets } = await inquirer.prompt([
        {
          type: 'confirm',
          name: 'clearAllTargets',
          message: 'Clear all target tables before migration?',
          default: false
        },
        {
          type: 'confirm',
          name: 'confirmAll',
          message: chalk.yellow(`This will migrate ${tables.length} tables. Continue?`),
          default: false
        }
      ]);

      if (!confirmAll) {
        console.log(chalk.yellow('Migration cancelled'));
        return true;
      }

      const results = [];
      for (const table of tables) {
        const result = await migrator.migrateTable(table, { clearTarget: clearAllTargets });
        results.push({ table, ...result });
      }

      console.log(chalk.cyan('\n=== Migration Summary ==='));
      const successful = results.filter(r => r.success).length;
      console.log(chalk.green(`✓ Successful: ${successful}/${tables.length}`));

      const failed = results.filter(r => !r.success);
      if (failed.length > 0) {
        console.log(chalk.red(`✗ Failed: ${failed.length}`));
        failed.forEach(f => console.log(chalk.red(`  • ${f.table}: ${f.error}`)));
      }
      return true;

    case 'verify':
      const { verifyTable } = await inquirer.prompt([
        {
          type: 'list',
          name: 'verifyTable',
          message: 'Select table to verify:',
          choices: ['All tables', ...tables]
        }
      ]);

      if (verifyTable === 'All tables') {
        const verifyResults = [];
        for (const table of tables) {
          const match = await migrator.verifyTableData(table);
          verifyResults.push({ table, match });
        }

        console.log(chalk.cyan('\n=== Verification Summary ==='));
        const matching = verifyResults.filter(r => r.match).length;
        console.log(chalk.green(`✓ Matching: ${matching}/${tables.length}`));

        const mismatched = verifyResults.filter(r => !r.match);
        if (mismatched.length > 0) {
          console.log(chalk.red(`✗ Mismatched: ${mismatched.length}`));
          mismatched.forEach(m => console.log(chalk.red(`  • ${m.table}`)));
        }
      } else {
        await migrator.verifyTableData(verifyTable);
      }
      return true;

    case 'exit':
      return false;
  }
}

async function main() {
  console.log(chalk.cyan.bold('\n╔════════════════════════════════════════╗'));
  console.log(chalk.cyan.bold('║   PostgreSQL Database Migration Tool  ║'));
  console.log(chalk.cyan.bold('╔════════════════════════════════════════╗\n'));

  const { sourceUrl, targetUrl } = await inquirer.prompt([
    {
      type: 'input',
      name: 'sourceUrl',
      message: 'Enter source database URL:',
      validate: (input) => input.length > 0 || 'URL cannot be empty'
    },
    {
      type: 'input',
      name: 'targetUrl',
      message: 'Enter target database URL:',
      validate: (input) => input.length > 0 || 'URL cannot be empty'
    }
  ]);

  const migrator = new DatabaseMigrator(sourceUrl, targetUrl);

  const connected = await migrator.validateConnections();
  if (!connected) {
    console.log(chalk.red('\nFailed to connect to databases. Exiting...'));
    process.exit(1);
  }

  console.log(chalk.green('\n✓ Both databases are connected and ready!\n'));

  let continueRunning = true;
  while (continueRunning) {
    continueRunning = await showMenu(migrator);
  }

  await migrator.close();
  console.log(chalk.cyan('\n👋 Goodbye!\n'));
}

main().catch(error => {
  console.error(chalk.red('Fatal error:'), error);
  process.exit(1);
});
