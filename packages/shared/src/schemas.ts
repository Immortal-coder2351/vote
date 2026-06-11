import { z } from 'zod';

/**
 * Aadhaar number schema — must be exactly 12 digits.
 * Requirement 1.1: System SHALL validate the format as a 12-digit number.
 */
export const AadhaarSchema = z
  .string()
  .trim()
  .regex(/^\d{12}$/, {
    message: 'Aadhaar number must be exactly 12 digits',
  });

export type Aadhaar = z.infer<typeof AadhaarSchema>;

/**
 * PAN (Permanent Account Number) schema.
 * Format: 5 uppercase letters + 4 digits + 1 uppercase letter (e.g. ABCDE1234F).
 * Requirement 2.1: System SHALL validate the format as 10 alphanumeric characters.
 */
export const PANSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{5}[0-9]{4}[A-Z]{1}$/, {
    message: 'PAN must be in the format AAAAA9999A (5 letters, 4 digits, 1 letter)',
  });

export type PAN = z.infer<typeof PANSchema>;

/**
 * Voter ID (EPIC) schema.
 * Format: 3 uppercase letters followed by 7 digits (e.g. ABC1234567).
 * Requirement 4.1: System SHALL validate the format according to Election Commission standards.
 */
export const VoterIDSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{3}[0-9]{7}$/, {
    message: 'Voter ID must be in the format AAA1234567 (3 letters followed by 7 digits)',
  });

export type VoterID = z.infer<typeof VoterIDSchema>;

/**
 * Election category — governs location-based eligibility rules.
 * Requirement 14.1: System SHALL require selection of one category from (National, State, Local).
 */
export const ElectionCategorySchema = z.enum(['National', 'State', 'Local']);
export type ElectionCategory = z.infer<typeof ElectionCategorySchema>;

/**
 * Election status state machine.
 * Valid forward transitions: draft → published → active → ended
 * Suspension: published | active → suspended
 */
export const ElectionStatusSchema = z.enum([
  'draft',
  'published',
  'active',
  'ended',
  'suspended',
]);
export type ElectionStatus = z.infer<typeof ElectionStatusSchema>;

/**
 * Voter registration status.
 */
export const RegistrationStatusSchema = z.enum(['pending', 'approved', 'rejected']);
export type RegistrationStatus = z.infer<typeof RegistrationStatusSchema>;

/**
 * Location criteria attached to an election.
 */
export const LocationCriteriaSchema = z
  .object({
    state: z.string().min(1).optional(),
    district: z.string().min(1).optional(),
    municipality: z.string().min(1).optional(),
    village: z.string().min(1).optional(),
    ward: z.string().min(1).optional(),
    constituency: z.string().min(1).optional(),
  })
  .strict();

export type LocationCriteria = z.infer<typeof LocationCriteriaSchema>;

/**
 * Voter location (populated from Voter ID validation).
 */
export const VoterLocationSchema = z
  .object({
    state: z.string().min(1).optional(),
    district: z.string().min(1).optional(),
    municipality: z.string().min(1).optional(),
    village: z.string().min(1).optional(),
    ward: z.string().min(1).optional(),
    constituency: z.string().min(1).optional(),
  })
  .strict();

export type VoterLocation = z.infer<typeof VoterLocationSchema>;

/**
 * Voter registration request schema.
 * Requirement 12.1
 */
export const VoterRegistrationSchema = z.object({
  name: z.string().trim().min(2, 'Name must be at least 2 characters'),
  email: z.string().trim().toLowerCase().email('Invalid email address'),
  mobile: z
    .string()
    .trim()
    .regex(/^[6-9]\d{9}$/, 'Mobile must be a valid 10-digit Indian mobile number'),
  date_of_birth: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date of birth must be in YYYY-MM-DD format'),
});

export type VoterRegistration = z.infer<typeof VoterRegistrationSchema>;

/**
 * OTP confirmation schema.
 */
export const OtpConfirmSchema = z.object({
  otp_session_id: z.string().uuid(),
  otp: z
    .string()
    .regex(/^\d{6}$/, 'OTP must be exactly 6 digits'),
});

export type OtpConfirm = z.infer<typeof OtpConfirmSchema>;

/**
 * Vote cast request schema.
 * Requirement 23.3–23.5
 */
export const VoteCastSchema = z.object({
  election_id: z.string().uuid(),
  election_candidate_id: z.string().uuid(),
  device_fingerprint: z.string().min(8, 'Device fingerprint is required'),
  confirmation_token: z.string().min(1, 'Confirmation token is required'),
});

export type VoteCast = z.infer<typeof VoteCastSchema>;

/**
 * JWT role claim values.
 */
export const UserRoleSchema = z.enum(['voter', 'admin']);
export type UserRole = z.infer<typeof UserRoleSchema>;

/**
 * Standard API error shape.
 */
export const ApiErrorSchema = z.object({
  error: z.string(),
  code: z.string(),
  request_id: z.string().uuid(),
  retry_after: z.number().int().nonnegative().optional(),
});

export type ApiError = z.infer<typeof ApiErrorSchema>;
