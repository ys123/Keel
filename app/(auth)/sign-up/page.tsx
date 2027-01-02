import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { signUpDisabled } from '@/lib/auth/signup';
import SignUpForm from './SignUpForm';

// Direct visits to /sign-up on a closed instance say why there is no form, instead of failing on submit.
export default async function SignUp() {
    if (!signUpDisabled()) return <SignUpForm />;
    const t = await getTranslations('SignUp');
    return (
        <>
            <h1 className="form-title mb-2">{t('title')}</h1>
            <p className="mb-8 text-faint">{t('closed')}</p>
            <Link href="/sign-in" className="footer-link text-sm">{t('signIn')}</Link>
        </>
    );
}
