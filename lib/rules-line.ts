// 12-17 test report N-3 (BUG-02 follow-up): what the calculator's rules line may say. Until the server has answered,
// the line shows no rules at all (the defaults — single limit, whole shares — flashed for 3–5 s on a phone); a failed
// read shows only the error; the defaults are named only when the server confirms there is no saved policy.
export type RulesLineState = 'loading' | 'failed' | 'default' | 'policy';

export function rulesLineState(policy: { current: unknown } | null | undefined, failed: boolean): RulesLineState {
    if (failed) return 'failed';
    if (policy === undefined) return 'loading';
    return policy?.current ? 'policy' : 'default';
}
