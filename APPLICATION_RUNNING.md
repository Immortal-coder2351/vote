# 🚀 Online Voting System - Application Running

## Status: ✅ FULLY OPERATIONAL

Both frontend and backend servers are running and ready for use!

---

## 🌐 Access URLs

### Frontend (User Interface)
- **URL**: http://localhost:3000
- **Status**: ✅ Running
- **Framework**: Next.js 14.2.2
- **Purpose**: Voter registration, verification, and voting interface

### Backend (API Server)
- **URL**: http://localhost:4000
- **Status**: ✅ Running
- **Mode**: DEMO (In-Memory Storage)
- **API Base**: http://localhost:4000/api/v1

---

## 📋 Available Features

### For Voters
1. **Registration** - Create voter account with personal details
2. **4-Level Verification**:
   - ✅ Aadhaar OTP Verification
   - ✅ PAN Verification
   - ✅ Face eKYC Verification
   - ✅ Voter ID Verification
3. **Vote Casting** - Cast encrypted votes in active elections
4. **Vote Receipt** - Download vote confirmation receipt
5. **Results View** - View published election results

### For Administrators
1. **Election Management** - Create and manage elections
2. **Candidate Management** - Add and manage candidates
3. **Voter Management** - Approve/reject registrations
4. **Results Publishing** - Publish and analyze results
5. **Audit Logs** - View system audit trail
6. **Security Monitoring** - Monitor system security

---

## 🎯 Quick Start Guide

### Step 1: Open the Application
Open your web browser and navigate to:
```
http://localhost:3000
```

### Step 2: Register as a Voter
1. Click "Register" on the homepage
2. Fill in your details:
   - Name
   - Email
   - Mobile (10 digits)
   - Date of Birth (YYYY-MM-DD)
3. Submit the registration form

### Step 3: Complete Verification
After registration, complete all 4 verification levels:

**Level 1: Aadhaar OTP**
- Enter 12-digit Aadhaar number
- Receive OTP (check backend logs in DEMO mode)
- Enter OTP to verify

**Level 2: PAN**
- Enter PAN number (Format: ABCDE1234F)
- System validates format

**Level 3: Face eKYC**
- Upload face photo or capture via webcam
- System matches with existing records

**Level 4: Voter ID**
- Enter Voter ID (Format: ABC1234567)
- System validates against ECI database (mocked)

### Step 4: Vote in Election
1. Once verified, you'll be approved to vote
2. Browse available elections
3. Select "Demo General Election 2025"
4. Choose your candidate:
   - **Priya Verma** (🌸 National Progressive Party)
   - **Rahul Kumar** (⚡ Democratic Alliance)
5. Cast your vote
6. Download receipt

### Step 5: View Results
- After voting closes, check the results page
- View vote counts and winner

---

## 🎪 Demo Election Available

A pre-seeded election is ready for testing:

**Election**: Demo General Election 2025
- **Status**: Active
- **Start**: Running now
- **End**: 24 hours from start
- **Category**: National

**Candidates**:
1. **Priya Verma**
   - Party: National Progressive Party
   - Symbol: 🌸
   - Bio: Experienced leader committed to digital governance

2. **Rahul Kumar**
   - Party: Democratic Alliance
   - Symbol: ⚡
   - Bio: Champion of rural development and education

---

## 🔧 Developer Information

### Running Processes

**Backend Server (Terminal 5)**
- Command: `npm run dev` (in apps/backend)
- Process: tsx watch mode
- Port: 4000
- Logs: Real-time server logs

**Frontend Server (Terminal 8)**
- Command: `npm run dev` (in apps/frontend)
- Process: Next.js dev server
- Port: 3000
- Logs: Real-time build and request logs

### API Endpoints

**Authentication**
```
POST /api/v1/auth/register          - Register new voter
POST /api/v1/auth/login             - Login (if implemented)
```

**Verification**
```
POST /api/v1/verify/aadhaar/initiate   - Initiate Aadhaar OTP
POST /api/v1/verify/aadhaar/confirm    - Confirm Aadhaar OTP
POST /api/v1/verify/pan                - Verify PAN
POST /api/v1/verify/face               - Face eKYC
POST /api/v1/verify/voter-id           - Verify Voter ID
```

**Elections**
```
GET  /api/v1/elections              - List all elections
GET  /api/v1/elections/:id          - Get election details
GET  /api/v1/elections/:id/candidates - Get candidates
POST /api/v1/elections              - Create election (admin)
```

**Voting**
```
POST /api/v1/votes                  - Cast a vote
GET  /api/v1/votes/receipt/:id      - Get vote receipt
```

**Results**
```
GET  /api/v1/results/:electionId    - Get election results
```

**Admin**
```
GET  /api/v1/admin/voters           - List voters
PUT  /api/v1/admin/voters/:id       - Update voter status
GET  /api/v1/admin/audit-logs       - View audit logs
GET  /api/v1/admin/security         - Security metrics
```

### Testing API with cURL

**Register a voter:**
```bash
curl -X POST http://localhost:4000/api/v1/auth/register \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Test User",
    "email": "test@example.com",
    "mobile": "9876543210",
    "date_of_birth": "1990-01-01"
  }'
```

**List elections:**
```bash
curl http://localhost:4000/api/v1/elections \
  -H "Authorization: Bearer <your-token>"
```

---

## 📊 System Architecture

### Frontend Stack
- **Framework**: Next.js 14.2.2
- **Styling**: Tailwind CSS + shadcn/ui
- **State Management**: Zustand
- **API Client**: TanStack Query
- **Form Handling**: React Hook Form + Zod
- **Animations**: Framer Motion

### Backend Stack
- **Runtime**: Node.js with TypeScript
- **Framework**: Express.js
- **Authentication**: JWT (RS256 with PEM keys)
- **Validation**: Zod schemas
- **Logging**: Pino
- **Storage**: In-memory (DEMO mode)
- **Encryption**: AES-256-GCM for PII

### Security Features
- ✅ RS256 JWT tokens (3600s expiry)
- ✅ AES-256-GCM encryption for personal data
- ✅ Password hashing (bcrypt)
- ✅ Rate limiting on sensitive endpoints
- ✅ CORS configuration
- ✅ Request ID tracking
- ✅ Comprehensive audit logging
- ✅ Device fingerprinting
- ✅ One vote per voter per election

---

## 🛠️ Troubleshooting

### Frontend Not Loading
```bash
# Check if frontend is running
curl http://localhost:3000

# Restart frontend
cd apps/frontend
npm run dev
```

### Backend Not Responding
```bash
# Check if backend is running
curl http://localhost:4000/api/v1/elections

# Restart backend
cd apps/backend
npm run dev
```

### Port Already in Use
If ports 3000 or 4000 are already in use:

**Option 1: Kill existing process**
```powershell
# Find process on port 3000
netstat -ano | findstr :3000

# Kill process (use PID from above)
taskkill /PID <PID> /F
```

**Option 2: Change port**
- Frontend: Edit `apps/frontend/package.json` → change port in dev script
- Backend: Edit `apps/backend/.env` → change PORT value

### Clear All Data
Since we're in DEMO mode, simply restart the backend:
```bash
# Stop backend (Ctrl+C in terminal)
# Start again
cd apps/backend
npm run dev
```

---

## 📝 Important Notes

### DEMO Mode Limitations
- ✅ No PostgreSQL required
- ✅ No Redis required
- ⚠️ Data is in-memory (lost on restart)
- ⚠️ OTPs are logged to console
- ⚠️ External API calls are stubbed

### For Production Use
To prepare for production:
1. Set up PostgreSQL database
2. Set up Redis for caching and queues
3. Set `DEMO_MODE=false` in `.env`
4. Configure real external APIs:
   - UIDAI for Aadhaar
   - NSDL for PAN
   - AWS Rekognition for Face matching
   - ECI API for Voter ID
5. Set up email (SES) and SMS (Twilio)
6. Configure proper CORS origins
7. Set up SSL/TLS certificates
8. Configure backup jobs
9. Set up monitoring and alerts

---

## 🎉 Success Indicators

Your application is working correctly if you can:
- ✅ Open http://localhost:3000 and see the homepage
- ✅ Register a new voter without errors
- ✅ Receive a verification token
- ✅ Complete Aadhaar OTP verification
- ✅ Complete all 4 verification levels
- ✅ See the "Demo General Election 2025"
- ✅ Cast a vote for a candidate
- ✅ Download vote receipt
- ✅ View results after voting

---

## 📞 Support

If you encounter any issues:
1. Check server logs in the terminals
2. Verify both servers are running
3. Check browser console for frontend errors
4. Review API responses in Network tab
5. Check the FIXES_COMPLETE.md for resolved issues

---

**Status**: ✅ All systems operational  
**Last Updated**: June 11, 2026  
**Version**: 1.0.0  
**Environment**: Development (DEMO Mode)

---

## 🚀 Happy Voting! 🗳️

Your secure, transparent, and accessible online voting system is ready!
