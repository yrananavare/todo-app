use rusqlite::{Connection, OpenFlags};
use std::io::{self, Write};
use std::time::Duration;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let path = std::env::args()
        .nth(1)
        .ok_or("Expected disposable database path")?;
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    conn.execute_batch("BEGIN IMMEDIATE")?;
    println!("locked");
    io::stdout().flush()?;
    std::thread::sleep(Duration::from_secs(5));
    conn.execute_batch("ROLLBACK")?;
    Ok(())
}
