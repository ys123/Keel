import Link from "next/link";
import { getTranslations } from "next-intl/server";
import DropTab from "@/components/shell/DropTab";

// Test report BUG-14: /stocks/<a symbol that doesn't exist> is a 404 that says so, with no Watch button and no tab
export default async function StockNotFound() {
    const t = await getTranslations('StockPage');
    return (
        <div className="card mx-auto mt-10 flex max-w-md flex-col gap-3 p-6 text-[14px]" data-stock-not-found>
            <DropTab />
            <h1 className="text-[18px] font-semibold">{t('notFoundTitle')}</h1>
            <p className="text-muted-foreground">{t('notFoundBody')}</p>
            <Link href="/watchlist" className="self-start underline">{t('notFoundBack')}</Link>
        </div>
    );
}
