import { signUpDisabled } from '@/lib/auth/signup';
import SignInForm from './SignInForm';

// The sign-up switch is read on the server so a closed instance never offers a create-account entry that only
// fails after the form is filled in.
export default function SignIn() {
    return <SignInForm signUpClosed={signUpDisabled()} />;
}
