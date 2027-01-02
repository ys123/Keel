import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import zh from '@/messages/zh.json';
import en from '@/messages/en.json';

// Merge glue: G2 priorOrderFilled / contradictoryFill display + C-18/B1 broker-named import copy.
const calc = readFileSync('components/calculator/Calculator.tsx', 'utf8')
    + readFileSync('components/calculator/OrderGatePanel.tsx', 'utf8');

describe('prior order filled this week pauses this week\'s plan', () => {
    it('copy says so in both locales, distinct from this week\'s own fill', () => {
        expect(zh.Calculator.priorOrderFilled).toContain('旧单本周成交，本周计划暂停');
        expect(zh.Calculator.stepPriorFilled).toContain('旧单本周成交，本周计划暂停');
        expect(en.Calculator.priorOrderFilled).toContain("earlier order filled this week");
        expect(en.Calculator.priorOrderFilled).toContain("plan is paused");
    });
    it('card shows the pause state and actionable excludes it (no copy / mark-placed button)', () => {
        expect(calc).toContain('data-guard="prior_order_filled"');
        expect(calc).toContain("t('priorOrderFilled')");
        expect(calc).toMatch(/const actionable =[^;]*!priorOrderFilled/);
        expect(calc).toMatch(/const earlier =[^;]*!priorOrderFilled/);
    });
});

describe('contradictory fill is distinguished from a generic reconciliation conflict', () => {
    it('copy names qty × price vs net amount and how it clears', () => {
        expect(zh.Calculator.contradictoryFill).toContain('股数×单价与净扣款对不上');
        expect(zh.Calculator.contradictoryFill).toContain('重传旧报表不能解除');
        expect(en.Calculator.contradictoryFill).toContain('quantity × price');
        expect(zh.Calculator.contradictoryFill).not.toBe(zh.Calculator.reconciliationConflict);
    });
    it('calculator checks contradictoryFill before the generic conflict', () => {
        const i = calc.indexOf("guide?.contradictoryFill");
        const j = calc.indexOf("guide?.reconciliationConflict");
        expect(i).toBeGreaterThan(-1);
        expect(i).toBeLessThan(j);
        expect(calc).toContain("t('contradictoryFill')");
    });
});

describe('C-18/B1 import copy names the portfolio source broker', () => {
    it('broker names per source, both locales', () => {
        expect(zh.Calculator.brokerImportName).toEqual({
            schwab_csv: '嘉信 CSV', ibkr_flex: 'IBKR Flex', manual: '手工流水', generic: '券商流水' });
        expect(en.Calculator.brokerImportName.schwab_csv).toBe('Schwab CSV');
        expect(en.Calculator.brokerImportName.ibkr_flex).toBe('IBKR Flex');
    });
    it('import strings take a {broker} placeholder instead of hardcoding Schwab', () => {
        for (const m of [zh, en]) {
            for (const k of ['importNever', 'stepFilled', 'stepFilledLink', 'importStaleLink', 'updateBroker', 'cashUnknownImport'] as const) {
                expect(m.Calculator[k], k).toContain('{broker}');
                expect(m.Calculator[k], k).not.toMatch(/Schwab|嘉信/);
            }
        }
    });
    it('calculator derives the name from guide.source and passes it everywhere', () => {
        expect(calc).toContain('brokerImportName.${guide?.source');
        for (const k of ['importNever', 'stepFilledLink', 'importStaleLink', 'updateBroker', 'cashUnknownImport']) {
            expect(calc).toContain(`t('${k}', { broker: brokerName })`);
        }
        expect(calc).toContain("t('stepFilled', { symbol: sym, broker: brokerName })");
    });
});
