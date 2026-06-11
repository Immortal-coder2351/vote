'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { apiRequest, ApiClientError } from '@/lib/api';
import { useRouter } from 'next/navigation';

export function FaceVerificationForm() {
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [fileBase64, setFileBase64] = useState<string | null>(null);
  const router = useRouter();

  const token = typeof window !== 'undefined' ? localStorage.getItem('voting_verification_token') : null;

  const handleFileSelect = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    // Validate file size (max 5MB)
    if (file.size > 5 * 1024 * 1024) {
      setError('Image size must be less than 5MB');
      return;
    }

    // Validate file type
    if (!file.type.startsWith('image/')) {
      setError('Please select a valid image file');
      return;
    }

    // Convert to base64
    const reader = new FileReader();
    reader.onload = (e) => {
      const base64 = e.target?.result as string;
      setFileBase64(base64);
      setPreview(base64);
      setError(null);
    };
    reader.readAsDataURL(file);
  };

  const onSubmit = async () => {
    if (!fileBase64) {
      setError('Please select a face image');
      return;
    }

    setIsLoading(true);
    setError(null);

    try {
      await apiRequest<{
        verified: boolean;
        confidence: number;
        message: string;
      }>('/mock/auth/verify/face', {
        method: 'POST',
        body: { faceImage: fileBase64 },
        requireAuth: true,
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });

      // Mark Face as verified and move to Voter ID verification
      localStorage.setItem('voting_face_verified', 'true');
      router.push('/verify/voter-id');
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message || 'Face verification failed. Please try again with a clearer image.');
      } else {
        setError('An unexpected error occurred');
      }
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <Label htmlFor="face-upload" className="block mb-4">
          Upload a clear face image
        </Label>

        <div className="border-2 border-dashed border-gray-300 rounded-lg p-6 text-center">
          {preview ? (
            <div>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={preview} alt="Face preview" className="max-h-48 mx-auto rounded-md mb-4" />
              <p className="text-sm text-gray-600 mb-4">Image selected</p>
            </div>
          ) : (
            <div>
              <p className="text-gray-600 text-sm mb-4">
                Upload a clear passport-style photo. The image will be used to verify your identity.
              </p>
              <p className="text-gray-500 text-xs">JPG, PNG up to 5MB</p>
            </div>
          )}

          <input
            id="face-upload"
            type="file"
            accept="image/*"
            onChange={handleFileSelect}
            className="hidden"
            disabled={isLoading}
          />

          <label htmlFor="face-upload" className="cursor-pointer">
            <span className="inline-block px-4 py-2 bg-primary text-white rounded-md hover:bg-primary-dark transition-colors">
              {preview ? 'Change Image' : 'Select Image'}
            </span>
          </label>
        </div>
      </div>

      {error && (
        <div className="p-3 bg-destructive/10 border border-destructive text-destructive rounded-md text-sm">
          {error}
        </div>
      )}

      <Button
        onClick={onSubmit}
        className="w-full"
        disabled={isLoading || !fileBase64}
      >
        {isLoading ? 'Verifying Face...' : 'Verify Face'}
      </Button>

      <Button
        type="button"
        variant="outline"
        className="w-full"
        onClick={() => router.push('/verify/pan')}
      >
        Back
      </Button>
    </div>
  );
}
