'use client';

import { useState } from 'react';
import { Dialog, DialogContent, DialogTitle, DialogDescription, DialogTrigger } from '@/components/ui/dialog';
import { useForm } from "react-hook-form";
import { toast } from "@/lib/toast";
import { useTranslations } from "next-intl";
import InputField from "@/components/forms/InputField";
import PasswordRequirements from "@/components/forms/PasswordRequirements";
import { passwordValidation } from "@/lib/constants";
import { changePassword } from "@/lib/actions/profile.actions";

type PasswordInput = { currentPassword: string; newPassword: string };

export default function PasswordForm() {
    const [open, setOpen] = useState(false);
    const tp = useTranslations('ProfilePage');
    const t = useTranslations('PasswordForm');
    const tPassword = useTranslations('Password');
    const { register, handleSubmit, watch, reset, formState: { errors, isSubmitting } } = useForm<PasswordInput>({
        defaultValues: { currentPassword: '', newPassword: '' },
        mode: 'onBlur',
    });

    const onSubmit = async (values: PasswordInput) => {
        const result = await changePassword(values);
        if (!result.success) {
            toast.error(t('notChanged'), { description: result.error });
            return;
        }
        toast.success(t('changed'), { description: t('otherDevicesSignedOut') });
        reset();
        setOpen(false);
    };

    return (
        <Dialog open={open} onOpenChange={v => { if (!isSubmitting) { reset(); setOpen(v); } }}>
            <div className="profile-row justify-between p-4">
                <span className="section-sub text-faint">{tp('passwordSub')}</span>
                <DialogTrigger asChild><button type="button" className="btn btn-primary">{t('submit')}</button></DialogTrigger>
            </div>
            <DialogContent className="max-h-[90dvh] overflow-y-auto">
                <DialogTitle>{t('submit')}</DialogTitle>
                <DialogDescription>{tp('passwordSub')}</DialogDescription>
        <form onSubmit={handleSubmit(onSubmit)} className="flex flex-col gap-4 p-4">
            <InputField
                name="currentPassword"
                label={t('currentLabel')}
                placeholder={t('currentPlaceholder')}
                type="password"
                register={register}
                error={errors.currentPassword}
                validation={{ required: t('currentRequired') }}
            />
            <div className="flex flex-col gap-2">
                <InputField
                    name="newPassword"
                    label={t('newLabel')}
                    placeholder={t('newPlaceholder')}
                    type="password"
                    register={register}
                    error={errors.newPassword}
                    validation={passwordValidation({ required: tPassword('required'), minLength: tPassword('minLength'), pattern: tPassword('pattern') })}
                />
                <PasswordRequirements password={watch('newPassword') ?? ''} />
            </div>
            <button type="submit" disabled={isSubmitting} className="btn btn-primary self-end">
                {isSubmitting ? t('submitting') : t('submit')}
            </button>
        </form>
            </DialogContent>
        </Dialog>
    );
}
