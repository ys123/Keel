#!/usr/bin/env node

/**
 * Environment Variables Checker
 * Run: node scripts/check-env.mjs
 *
 * Checks your .env file against the requirements for OpenStock.
 * Provides detailed feedback on missing, present, and deprecated variables,
 * along with guidance on how to fix common issues.
 */

import 'dotenv/config';

// =============================================
// VARIABLE CATEGORIES
// =============================================

/**
 * REQUIRED: Must be set for the app to function.
 * These will cause the script to exit with code 1 if missing.
 */
const requiredVars = {
    // Database (MongoDB Atlas or local Docker)
    'MONGODB_URI': 'MongoDB connection string (Atlas: mongodb+srv://... | Docker: mongodb://root:example@mongodb:27017/openstock?authSource=admin)',

    // Better Auth
    'BETTER_AUTH_SECRET': 'Secret key for Better Auth (generate with: openssl rand -hex 32)',
    'BETTER_AUTH_URL': 'Auth URL (e.g., http://localhost:3000 or https://your-domain.com)',

};

// The Finnhub key can be set under any of these names (checked separately below)
const finnhubKeyNames = ['FINNHUB_API_KEYS', 'FINNHUB_API_KEY', 'NEXT_PUBLIC_FINNHUB_API_KEY'];

/**
 * OPTIONAL: Can be set but not required for basic functionality.
 * These are checked and reported but won't cause failure.
 */
const optionalVars = {
    // Email (Nodemailer via Gmail). Only used for password reset emails; without it the app runs and reset is disabled.
    'NODEMAILER_EMAIL': 'Gmail address that sends password reset emails',
    'NODEMAILER_PASSWORD': 'Gmail app password (use App Passwords if 2FA enabled; not your regular password)',

    // Market data with a key: Tiingo (daily bars, dividends, live prices) and Alpha Vantage (ETF holdings, financials)
    'TIINGO_API_KEY': 'Server-wide fallback Tiingo key, used when a user has not saved one in Profile → API keys',
    'ALPHA_VANTAGE_API_KEY': 'Server-wide fallback Alpha Vantage key, used when a user has not saved one in Profile → API keys',

    // Encrypts the API keys users save in Profile (checked separately below)
    'SECRETS_ENCRYPTION_KEY': 'Master key for saved API keys: 32 random bytes as base64 (generate with: openssl rand -base64 32)',

    // Market data freshness (fixed at build time: rebuild after changing it)
    'NEXT_PUBLIC_OPENSTOCK_DATA_MODE': '"cached" (default: quotes refresh hourly, shared by everyone) or "realtime" (every 15s)',

    // Private instance: refuse new accounts once the owner has one
    'DISABLE_SIGNUP': '"true" refuses new sign-ups (email and social); existing accounts sign in as usual',
    'ALLOWED_ORIGINS': 'Extra addresses the app is opened at, comma-separated (only behind a proxy that rewrites Host)',
    'CRON_SECRET': 'Secret for the daily IBKR pull and daily-bar fill (POST /api/ledger/ibkr-sync and /api/market/sync-bars from the router crontab), at least 16 characters (openssl rand -hex 24)',
    'OPENSTOCK_URL': 'Where the router crontab scripts reach the app (default http://127.0.0.1:3000), e.g. http://192.168.100.1:3000 when compose publishes the port on the LAN address only',

    // Docker Compose only
    'MONGO_ROOT_PASSWORD': 'Root password for the Compose MongoDB (use the same one in MONGODB_URI)',

    // Social sign-in (Better Auth)
    'GOOGLE_CLIENT_ID': 'Google OAuth client ID (callback: <BETTER_AUTH_URL>/api/auth/callback/google)',
    'GOOGLE_CLIENT_SECRET': 'Google OAuth client secret',
    'GITHUB_CLIENT_ID': 'GitHub OAuth app client ID (callback: <BETTER_AUTH_URL>/api/auth/callback/github)',
    'GITHUB_CLIENT_SECRET': 'GitHub OAuth app client secret',
};

/**
 * DEPRECATED: Still supported but prefer the new name.
 * Warns if these are set so you can migrate away.
 */
const deprecatedVars = {
    'FINNHUB_BASE_URL': 'Not used: OpenStock always calls https://finnhub.io/api/v1. Safe to delete.',
};

// =============================================
// STATE TRACKING
// =============================================

const state = {
    present: [],
    missing: [],
    warnings: [],
    notices: [],
    invalid: [],
    optionalPresent: [],
};

// =============================================
// MASKING HELPER
// =============================================

/**
 * Masks sensitive values for display.
 * Shows first 4 chars and last 4 chars, with *** in middle.
 * For very short values, shows *** entirely.
 */
function maskValue(value) {
    if (value.length <= 4) {
        return '****';
    }
    return value.substring(0, 4) + '***' + value.substring(value.length - 4);
}

// =============================================
// CHECK ALL VARIABLES
// =============================================

console.log('🔍 Checking Environment Variables...\n');
console.log('='.repeat(70));

// 1. Check required variables
for (const [key, description] of Object.entries(requiredVars)) {
    const value = process.env[key];
    const trimmed = value ? value.trim() : '';

    if (!trimmed) {
        state.missing.push({
            key,
            description,
            severity: 'critical',
            hint: getHint(key),
        });
    } else {
        state.present.push({
            key,
            description,
            value: maskValue(trimmed),
            category: 'required',
        });
    }
}

// 1b. A Finnhub key under any of its names. Optional since R61 (batch 10): a key saved in Profile → API keys comes
// first; this is the fallback for accounts that saved none and for jobs with no signed-in user.
const finnhubKey = finnhubKeyNames.find((key) => process.env[key]?.trim());
if (finnhubKey) {
    state.present.push({ key: finnhubKey, description: 'Finnhub API key (optional: fallback when none is saved in Profile)', value: maskValue(process.env[finnhubKey].trim()), category: 'optional' });
} else {
    state.notices.push({
        key: finnhubKeyNames.join(' or '),
        message: 'Not set (optional): save a Finnhub key in Profile → API keys, or set FINNHUB_API_KEY (several, comma-separated, in FINNHUB_API_KEYS) as the fallback. Free at finnhub.io.',
    });
}

// 1b'. A private instance should close sign-up once its owner's account exists (R35): a warning, not an error
if (process.env.DISABLE_SIGNUP?.trim().toLowerCase() !== 'true') {
    state.notices.push({
        key: 'DISABLE_SIGNUP',
        message: 'Not "true": anyone who can reach the app can create an account. Once your own account exists, set DISABLE_SIGNUP=true.',
    });
}

// 1c. SECRETS_ENCRYPTION_KEY is optional, but when set it must be 32 bytes of base64
const secretsKey = process.env.SECRETS_ENCRYPTION_KEY?.trim();
if (!secretsKey) {
    state.notices.push({
        key: 'SECRETS_ENCRYPTION_KEY',
        message: 'Not set: API keys can\'t be saved in Profile (the server-wide TIINGO_API_KEY / ALPHA_VANTAGE_API_KEY still work). Generate one with: openssl rand -base64 32',
    });
} else if (!/^[A-Za-z0-9+/]+={0,2}$/.test(secretsKey) || Buffer.from(secretsKey, 'base64').length !== 32) {
    state.invalid.push({
        key: 'SECRETS_ENCRYPTION_KEY',
        message: 'Must be 32 random bytes encoded as base64. Generate one with: openssl rand -base64 32',
    });
}

// 2. Check deprecated variables
for (const [key, description] of Object.entries(deprecatedVars)) {
    const value = process.env[key];
    if (value && value.trim()) {
        state.warnings.push({
            key,
            description,
            message: 'This variable is deprecated. Please use the recommended alternative.',
        });
    }
}

// 3. Check optional variables
for (const [key, description] of Object.entries(optionalVars)) {
    const value = process.env[key];
    if (value && value.trim()) {
        state.optionalPresent.push({
            key,
            description,
            // The master key is never printed, not even in part
            value: key === 'SECRETS_ENCRYPTION_KEY' || key === 'CRON_SECRET' ? '(set, hidden)' : maskValue(value.trim()),
        });
    }
}

// =============================================
// DISPLAY RESULTS
// =============================================

// Helper function to get hint for missing vars
function getHint(key) {
    const hints = {
        'MONGODB_URI': 'Use Atlas URI (mongodb+srv://...) or Docker connection string',
        'BETTER_AUTH_SECRET': 'Generate with: openssl rand -hex 32',
        'BETTER_AUTH_URL': 'e.g., http://localhost:3000 or https://your-domain.com',
        'NODEMAILER_EMAIL': 'Your Gmail address',
        'NODEMAILER_PASSWORD': 'Generate Gmail App Password: myaccount.google.com → Security → App passwords',
    };
    return hints[key] || 'Check the OpenStock API_DOCS.md for setup instructions';
}

// Display Present Required Variables
console.log('\n✅ Present Required Variables:');
console.log('-'.repeat(70));
if (state.present.length === 0) {
    console.log('  None found');
} else {
    state.present.forEach(({ key, description, value }) => {
        console.log(`  ✓ ${key}`);
        console.log(`    ${description}`);
        console.log(`    Value: ${value}`);
    });
}

// Display Missing Required Variables
if (state.missing.length > 0) {
    console.log('\n❌ Missing Required Variables:');
    console.log('-'.repeat(70));
    state.missing.forEach(({ key, description, hint }) => {
        console.log(`  ✗ ${key}`);
        console.log(`    ${description}`);
        console.log(`    ⚠ ${hint}`);
    });
}

// Display Deprecated Variables Warnings
if (state.warnings.length > 0) {
    console.log('\n⚠️  Deprecated Variables:');
    console.log('-'.repeat(70));
    state.warnings.forEach(({ key, description, message }) => {
        console.log(`  ⚠ ${key}`);
        console.log(`    ${description}`);
        console.log(`    ${message}`);
    });
}

// Display Invalid Variables
if (state.invalid.length > 0) {
    console.log('\n❌ Invalid Variables:');
    console.log('-'.repeat(70));
    state.invalid.forEach(({ key, message }) => {
        console.log(`  ✗ ${key}`);
        console.log(`    ${message}`);
    });
}

// Display Warnings
if (state.notices.length > 0) {
    console.log('\n⚠️  Warnings:');
    console.log('-'.repeat(70));
    state.notices.forEach(({ key, message }) => {
        console.log(`  ⚠ ${key}`);
        console.log(`    ${message}`);
    });
}

// Display Present Optional Variables
console.log('\n📦 Present Optional Variables:');
console.log('-'.repeat(70));
if (state.optionalPresent.length === 0) {
    console.log('  None found (features will work without these)');
} else {
    state.optionalPresent.forEach(({ key, description, value }) => {
        console.log(`  ✓ ${key}`);
        console.log(`    ${description}`);
        console.log(`    Value: ${value}`);
    });
}

// =============================================
// SUMMARY AND EXIT CODE
// =============================================

console.log('\n' + '='.repeat(70));
const criticalMissing = state.missing.filter(m => m.severity === 'critical').length;
const totalRequired = Object.keys(requiredVars).length;
const presentRequired = totalRequired - criticalMissing;

console.log(`Summary: ${presentRequired}/${totalRequired} required variables present`);
console.log(`Optional variables: ${state.optionalPresent.length}/${Object.keys(optionalVars).length} enabled`);

if (criticalMissing > 0 || state.invalid.length > 0) {
    if (criticalMissing > 0) console.log(`\n⚠️  ${criticalMissing} critical variable(s) are missing.`);
    if (state.invalid.length > 0) console.log(`\n⚠️  ${state.invalid.length} variable(s) are set but invalid.`);
    console.log('\nTo fix:');
    console.log('1. Create a .env file in the project root (copy from .env.example)');
    console.log('2. Add the missing variables listed above');
    console.log('3. Refer to API_DOCS.md for each variable\'s source and setup instructions');
    console.log('4. For Vercel: Add these in Project Settings > Environment Variables');
    process.exit(1);
} else {
    console.log('\n✅ All required environment variables are set!');
    console.log('   Optional integrations are available if configured.');
    process.exit(0);
}
