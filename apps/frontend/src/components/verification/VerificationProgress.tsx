'use client';

export function VerificationProgress({ step }: { step: 1 | 2 | 3 | 4 }) {
  const steps = [
    { number: 1, label: 'Aadhaar OTP', icon: '🆔' },
    { number: 2, label: 'PAN Verification', icon: '📋' },
    { number: 3, label: 'Face Verification', icon: '📸' },
    { number: 4, label: 'Voter ID', icon: '✓' },
  ];

  return (
    <div className="mb-8">
      <div className="flex justify-between items-center">
        {steps.map((s, idx) => (
          <div key={s.number} className="flex flex-col items-center flex-1">
            <div
              className={`w-12 h-12 rounded-full flex items-center justify-center text-xl font-bold mb-2 transition-all ${
                s.number < step
                  ? 'bg-success text-white'
                  : s.number === step
                    ? 'bg-primary text-white ring-4 ring-primary/30'
                    : 'bg-gray-200 text-gray-500'
              }`}
            >
              {s.number < step ? '✓' : s.icon}
            </div>
            <p
              className={`text-sm font-medium text-center ${
                s.number <= step ? 'text-gray-900' : 'text-gray-500'
              }`}
            >
              {s.label}
            </p>
            {idx < steps.length - 1 && (
              <div
                className={`h-1 flex-1 mx-2 mt-12 ${
                  s.number < step ? 'bg-success' : 'bg-gray-200'
                }`}
              />
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
