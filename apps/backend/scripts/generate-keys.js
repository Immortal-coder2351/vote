/**
 * Generate RS256 key pair for JWT signing (local development)
 * 
 * In production, keys would be managed by AWS KMS or Azure Key Vault.
 * This script generates a 2048-bit RSA key pair and saves to ./keys directory.
 * 
 * Usage: node scripts/generate-keys.js
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const keysDir = path.join(__dirname, '..', 'keys');

// Create keys directory if it doesn't exist
if (!fs.existsSync(keysDir)) {
  fs.mkdirSync(keysDir, { recursive: true });
  console.log(`✓ Created directory: ${keysDir}`);
}

// Generate RS256 key pair (2048-bit RSA)
console.log('Generating RS256 key pair (2048-bit)...');

const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: {
    type: 'spki',
    format: 'pem',
  },
  privateKeyEncoding: {
    type: 'pkcs8',
    format: 'pem',
  },
});

// Save keys to files
const privateKeyPath = path.join(keysDir, 'private.pem');
const publicKeyPath = path.join(keysDir, 'public.pem');

fs.writeFileSync(privateKeyPath, privateKey, { mode: 0o600 });
fs.writeFileSync(publicKeyPath, publicKey, { mode: 0o644 });

console.log(`✓ Private key saved to: ${privateKeyPath}`);
console.log(`✓ Public key saved to: ${publicKeyPath}`);
console.log('\nKey generation complete!');
console.log('\nUpdate your .env file with:');
console.log(`JWT_PRIVATE_KEY_PATH=${privateKeyPath}`);
console.log(`JWT_PUBLIC_KEY_PATH=${publicKeyPath}`);
