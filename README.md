# PostgreSQL Database Migration Tool

Interactive command-line tool for migrating data between PostgreSQL databases with batching support for medium to large datasets.

## Features

- **Connection Validation**: Verifies both source and target databases are accessible before migration
- **Interactive Menus**: User-friendly CLI interface for controlling the migration process
- **Batched Migration**: Handles medium-sized databases (1-10GB) efficiently with configurable batch sizes
- **Schema Comparison**: Compare table schemas between source and target databases
- **Dry Run Mode**: Preview migration without making changes
- **Data Verification**: Verify row counts match after migration
- **Single or Bulk Migration**: Migrate individual tables or all tables at once
- **Progress Tracking**: Real-time progress indicators for long-running operations
- **Error Handling**: Graceful error handling with detailed error messages

## Prerequisites

- Node.js (v18 or higher)
- npm or yarn
- Access to both source and target PostgreSQL databases
- Database connection strings for both databases

## Installation

1. Install dependencies:

```bash
npm install
```

## Usage

### Running the Migration Tool

```bash
npm run migrate
```

### Interactive Workflow

1. **Enter Database URLs**: When prompted, enter your source and target database connection strings
   ```
   postgresql://user:password@localhost:5432/source_db
   postgresql://user:password@localhost:5432/target_db
   ```

2. **Connection Validation**: The tool will automatically verify both connections

3. **Main Menu Options**:

   - **Show database information**: View all tables and row counts
   - **Compare table schemas**: Verify schema compatibility between source and target
   - **Dry run migration**: Preview what would be migrated without making changes
   - **Migrate single table**: Migrate one table at a time
   - **Migrate all tables**: Bulk migrate all tables
   - **Verify migrated data**: Check row counts match after migration
   - **Exit**: Close the tool

### Example Connection Strings

```
# Local database
postgresql://postgres:password@localhost:5432/mydb

# Remote database
postgresql://user:pass@db.example.com:5432/production

# With SSL
postgresql://user:pass@host:5432/db?sslmode=require

# Heroku-style
postgres://user:pass@ec2-instance.compute.amazonaws.com:5432/dbname
```

## Recommended Migration Workflow

1. **Validate Connections**
   - Run the tool and ensure both databases connect successfully

2. **Review Database Info**
   - Choose "Show database information" to see all tables and sizes

3. **Compare Schemas**
   - Use "Compare table schemas" to verify compatibility
   - Fix any schema mismatches before migrating

4. **Test with Dry Run**
   - Run "Dry run migration" to preview the migration
   - Start with a single table if unsure

5. **Migrate Data**
   - For critical data: migrate one table at a time
   - For bulk migration: use "Migrate all tables"
   - Choose whether to clear target tables first

6. **Verify Results**
   - Use "Verify migrated data" to confirm row counts match
   - Manually spot-check critical data

## Configuration

### Batch Size

The default batch size is 1000 rows per batch. To adjust this, modify the `batchSize` property in `migrate.js:11`:

```javascript
this.batchSize = 5000; // Increase for faster migration of simple data
```

Lower batch sizes (500-1000) are better for:
- Tables with large text/binary columns
- Limited memory environments
- Unstable network connections

Higher batch sizes (2000-5000) are better for:
- Tables with simple data types
- Fast, stable networks
- Ample available memory

## Safety Features

- **No automatic deletions**: Source data is never modified
- **Optional target clearing**: You choose whether to truncate target tables
- **Confirmation prompts**: Bulk operations require explicit confirmation
- **Transaction batching**: Data is committed in batches to prevent memory issues
- **Error isolation**: Failed table migrations don't stop the entire process

## Troubleshooting

### Connection Errors

- Verify database URLs are correct
- Check network connectivity
- Ensure database users have appropriate permissions
- For SSL connections, add `?sslmode=require` to the connection string

### Schema Mismatch

- Use "Compare table schemas" to identify differences
- Ensure target database has matching table structures
- Create missing tables in target before migration

### Memory Issues

- Reduce batch size in migrate.js
- Migrate large tables individually
- Consider upgrading Node.js memory limit: `NODE_OPTIONS=--max-old-space-size=4096 npm run migrate`

### Permission Errors

Ensure database users have these permissions:
- Source: `SELECT` on all tables
- Target: `SELECT`, `INSERT`, `TRUNCATE` on all tables

### Slow Migration

- Increase batch size for faster processing
- Check network latency between source and target
- Disable indexes on target temporarily (recreate after migration)
- Run migration from a server closer to the databases

## Limitations

- Currently supports PostgreSQL to PostgreSQL only
- Does not migrate:
  - Sequences/serial values (you may need to reset these)
  - Indexes (target tables should have these pre-created)
  - Triggers and functions
  - Permissions and roles
- Foreign key constraints must exist on target tables
- Does not handle ongoing writes to source database (use during maintenance window)

## Advanced Usage

### Environment Variables

Create a `.env` file to avoid entering URLs each time:

```bash
SOURCE_DB_URL=postgresql://user:pass@localhost:5432/source
TARGET_DB_URL=postgresql://user:pass@localhost:5432/target
```

Then modify migrate.js to read from environment (requires `dotenv` package).

### Logging

All operations are logged to console with color-coded status indicators:
- Green (✓): Success
- Yellow (⚠): Warning
- Red (✗): Error
- Blue: Info/Dry run

## License

MIT
