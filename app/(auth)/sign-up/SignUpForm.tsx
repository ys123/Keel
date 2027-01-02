'use client';

import { useForm } from "react-hook-form";
import { Button } from "@/components/ui/button";
import InputField from "@/components/forms/InputField";
import PasswordRequirements from "@/components/forms/PasswordRequirements";
import { passwordValidation } from "@/lib/constants";
import FooterLink from "@/components/forms/FooterLink";
import { signUpWithEmail } from "@/lib/actions/auth.actions";
import { useRouter } from "next/navigation";
import { toast } from "@/lib/toast";
import { useTranslations } from "next-intl";
import SocialAuthButtons from "@/components/forms/SocialAuthButtons";
import React, { useEffect } from "react";

const SignUpForm = () => {
    const t = useTranslations('SignUp');
    const tFields = useTranslations('AuthFields');
    const tPassword = useTranslations('Password');
    const router = useRouter()
    const {
        register,
        handleSubmit,
        watch,
        formState: { errors, isSubmitting },
    } = useForm<SignUpFormData>({
        defaultValues: {
            fullName: '',
            email: '',
            password: '',
        },
        mode: 'onBlur'
    },);

    const passwordValue = watch('password');

    useEffect(() => () => { toast.dismiss('auth-error'); }, []);

    const onSubmit = async (data: SignUpFormData) => {
        toast.dismiss('auth-error');
        try {
            const result = await signUpWithEmail(data);
            if (result.success) {
                toast.dismiss('auth-error');
                router.push('/dashboard');
                return;
            }
            toast.error(t('failed'), {
                id: 'auth-error',
                description: result.error ?? t('couldNotCreate'),
            });
        } catch (e) {
            console.error(e);
            toast.error(t('failed'), {
                id: 'auth-error',
                description: e instanceof Error ? e.message : t('failedGeneric')
            })
        }
    }

    return (
        <>
            <h1 className="form-title mb-2">{t('title')}</h1>
            <p className="mb-8 text-faint">{t('subtitle')}</p>

            <SocialAuthButtons />

            <form onSubmit={handleSubmit(onSubmit)} className="flex flex-col gap-8">
                <section className="flex flex-col gap-4" aria-label={t('accountSection')}>
                    <InputField
                        name="fullName"
                        label={t('fullNameLabel')}
                        placeholder={t('fullNamePlaceholder')}
                        register={register}
                        error={errors.fullName}
                        validation={{ required: t('fullNameRequired'), minLength: 2 }}
                    />
                    <InputField
                        name="email"
                        label={tFields('email')}
                        placeholder="you@example.com"
                        register={register}
                        error={errors.email}
                        validation={{
                            required: tFields('emailRequired'),
                            pattern: {
                                value: /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/,
                                message: tFields('emailInvalid')
                            }
                        }}
                    />
                    <div className="flex flex-col gap-2">
                        <InputField
                            name="password"
                            label={t('passwordLabel')}
                            placeholder={t('passwordPlaceholder')}
                            type="password"
                            register={register}
                            error={errors.password}
                            validation={passwordValidation({ required: tPassword('required'), minLength: tPassword('minLength'), pattern: tPassword('pattern') })}
                        />
                        <PasswordRequirements password={passwordValue ?? ''} />
                    </div>
                </section>


                <div className="flex flex-col gap-4">
                    <Button type="submit" disabled={isSubmitting} className="yellow-btn w-full">
                        {isSubmitting ? t('submitting') : t('submit')}
                    </Button>
                    <FooterLink text={t('haveAccount')} linkText={t('signIn')} href="/sign-in" />
                </div>

            </form>
        </>
    )
}
export default SignUpForm;
