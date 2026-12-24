use bcrypt::{hash, verify};

const BCRYPT_COST: u32 = 12;

pub fn hash_password(password: &str) -> Result<String, String> {
    hash(password, BCRYPT_COST).map_err(|e| {
        eprintln!("[selecttube] password hash error: {}", e);
        "Could not save password right now. Please try again.".to_string()
    })
}

pub fn verify_password(password: &str, hashed: &str) -> bool {
    verify(password, hashed).unwrap_or(false)
}
