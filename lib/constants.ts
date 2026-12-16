// Source of this instance (AGPL-3.0), linked at the bottom of Profile (R35)
export const SOURCE_CODE_URL = 'https://github.com/ys123/keel';

export const ALERT_TYPE_OPTIONS = [
    { value: 'upper', label: 'Upper' },
    { value: 'lower', label: 'Lower' },
];

export const CONDITION_OPTIONS = [
    { value: 'greater', label: 'Greater than (>)' },
    { value: 'less', label: 'Less than (<)' },
];

export const POPULAR_STOCKS = [
    { symbol: 'AAPL', name: 'Apple Inc', exchange: 'NASDAQ' },
    { symbol: 'MSFT', name: 'Microsoft Corp', exchange: 'NASDAQ' },
    { symbol: 'NVDA', name: 'NVIDIA Corp', exchange: 'NASDAQ' },
    { symbol: 'GOOGL', name: 'Alphabet Inc', exchange: 'NASDAQ' },
    { symbol: 'AMZN', name: 'Amazon.com Inc', exchange: 'NASDAQ' },
    { symbol: 'META', name: 'Meta Platforms Inc', exchange: 'NASDAQ' },
    { symbol: 'TSLA', name: 'Tesla Inc', exchange: 'NASDAQ' },
    { symbol: 'NFLX', name: 'Netflix Inc', exchange: 'NASDAQ' },
    { symbol: 'AMD', name: 'Advanced Micro Devices Inc', exchange: 'NASDAQ' },
    { symbol: 'JPM', name: 'JPMorgan Chase & Co', exchange: 'NYSE' },
];

export const NO_MARKET_NEWS =
    '<p class="mobile-text" style="margin:0 0 20px 0;font-size:16px;line-height:1.6;color:#4b5563;">No market news available today. Please check back tomorrow.</p>';

export const WATCHLIST_TABLE_HEADER = [
    'Company',
    'Symbol',
    'Price',
    'Change',
    'Market Cap',
    'P/E Ratio',
    'Alert',
    'Action',
];

// `key` is the message under Password.rules in messages/*.json
export const PASSWORD_RULES = [
    { key: 'min8', label: 'At least 8 characters', test: (pw: string) => pw.length >= 8 },
    { key: 'upper', label: 'At least 1 uppercase letter', test: (pw: string) => /[A-Z]/.test(pw) },
    { key: 'lower', label: 'At least 1 lowercase letter', test: (pw: string) => /[a-z]/.test(pw) },
    { key: 'number', label: 'At least 1 number', test: (pw: string) => /[0-9]/.test(pw) },
] as const;

type PasswordMessages = { required: string; minLength: string; pattern: string };

// Forms pass translated messages (Password namespace); the English defaults keep old callers working
export const passwordValidation = (messages: PasswordMessages = {
    required: 'Password is required',
    minLength: 'Password must be at least 8 characters',
    pattern: 'Password must include uppercase, lowercase, and a number',
}) => ({
    required: messages.required,
    minLength: { value: 8, message: messages.minLength },
    pattern: {
        value: /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{8,}$/,
        message: messages.pattern,
    },
});

export const PASSWORD_VALIDATION = passwordValidation();
