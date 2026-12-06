import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';

export type BookingFormData = {
  fullName: string;
  email: string;
  phone: string;
  service: string;
  destination: string;
  message: string;
  _gotcha: string;
  turnstileToken?: string;
  formToken?: string;
};

export function useBookingForm(
  successMessage: string,
  errorMessage: string,
  locale: string
) {
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const router = useRouter();

  // Returns true when the submission succeeded.
  const submitForm = async (data: BookingFormData): Promise<boolean> => {
    setIsSubmitting(true);
    setSubmitError(null);

    try {
      const res = await fetch('/api/contact', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...data, locale }),
      });

      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        const message =
          (json as { error?: string }).error ?? errorMessage;
        setSubmitError(message);
        toast.error(message);
        return false;
      }

      toast.success(successMessage);

      setTimeout(() => {
        router.push(`/${locale}/thank-you`);
      }, 1000);
      return true;
    } catch {
      setSubmitError(errorMessage);
      toast.error(errorMessage);
      return false;
    } finally {
      setIsSubmitting(false);
    }
  };

  return {
    isSubmitting,
    submitError,
    submitForm,
  };
}
