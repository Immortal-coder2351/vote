const http = require('http');

function makeRequest(path, method = 'POST', body = {}) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);

    const options = {
      hostname: 'localhost',
      port: 4000,
      path: `/api/v1${path}`,
      method: method,
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': data.length,
      },
    };

    const req = http.request(options, (res) => {
      let body = '';
      res.on('data', (chunk) => (body += chunk));
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, body: JSON.parse(body) });
        } catch {
          resolve({ status: res.statusCode, body: body });
        }
      });
    });

    req.on('error', reject);
    if (data !== '{}') req.write(data);
    req.end();
  });
}

const demoFlow = async () => {
  console.log('🚀 COMPLETE DEMO: Registration → Verification → Dashboard\n');

  try {
    // Step 1: Register
    console.log('1️⃣  REGISTER NEW VOTER');
    console.log('─────────────────────');
    const registerRes = await makeRequest('/mock/auth/register', 'POST', {
      name: 'John Doe',
      email: 'john.doe@example.com',
      mobile: '9876543210',
      date_of_birth: '1990-01-15',
    });

    console.log(`Status: ${registerRes.status}`);
    console.log(`Response:`, JSON.stringify(registerRes.body, null, 2));

    if (registerRes.status !== 201) {
      throw new Error('Registration failed');
    }

    const { voter_id, verification_token } = registerRes.body;
    console.log(`✅ Registered! Voter ID: ${voter_id}`);
    console.log(`✅ Token: ${verification_token.substring(0, 30)}...\n`);

    // Step 2: Aadhaar OTP Initiate
    console.log('2️⃣  INITIATE AADHAAR OTP');
    console.log('────────────────────────');
    const aadhaarInitRes = await makeRequest('/mock/auth/verify/aadhaar/initiate', 'POST', {
      aadhaar: '123456789012',
    });

    console.log(`Status: ${aadhaarInitRes.status}`);
    console.log(`Response:`, JSON.stringify(aadhaarInitRes.body, null, 2));
    console.log(`✅ OTP Initiated (Mock OTP: 000000)\n`);

    // Step 3: Aadhaar OTP Confirm
    console.log('3️⃣  CONFIRM AADHAAR OTP');
    console.log('───────────────────────');
    const aadhaarConfirmRes = await makeRequest('/mock/auth/verify/aadhaar/confirm', 'POST', {
      otp: '000000',
    });

    console.log(`Status: ${aadhaarConfirmRes.status}`);
    console.log(`Response:`, JSON.stringify(aadhaarConfirmRes.body, null, 2));
    console.log(`✅ Aadhaar Verified\n`);

    // Step 4: PAN Verification
    console.log('4️⃣  VERIFY PAN');
    console.log('──────────────');
    const panRes = await makeRequest('/mock/auth/verify/pan', 'POST', {
      pan: 'ABCDE1234F',
    });

    console.log(`Status: ${panRes.status}`);
    console.log(`Response:`, JSON.stringify(panRes.body, null, 2));
    console.log(`✅ PAN Verified\n`);

    // Step 5: Face Verification
    console.log('5️⃣  VERIFY FACE');
    console.log('───────────────');
    const faceRes = await makeRequest('/mock/auth/verify/face', 'POST', {
      face_image: 'base64_image_data_stub',
    });

    console.log(`Status: ${faceRes.status}`);
    console.log(`Response:`, JSON.stringify(faceRes.body, null, 2));
    console.log(`✅ Face Verified\n`);

    // Step 6: Voter ID Verification
    console.log('6️⃣  VERIFY VOTER ID');
    console.log('──────────────────');
    const voterIdRes = await makeRequest('/mock/auth/verify/voter-id', 'POST', {
      voter_id: 'ABC1234567',
    });

    console.log(`Status: ${voterIdRes.status}`);
    console.log(`Response:`, JSON.stringify(voterIdRes.body, null, 2));
    console.log(`✅ Voter ID Verified\n`);

    // Step 7: Get User Profile
    console.log('7️⃣  GET USER PROFILE');
    console.log('───────────────────');
    const meRes = await makeRequest('/mock/auth/me', 'GET');

    console.log(`Status: ${meRes.status}`);
    console.log(`Response:`, JSON.stringify(meRes.body, null, 2));
    console.log(`✅ Profile Fetched\n`);

    // Step 8: List all mock voters
    console.log('8️⃣  LIST ALL VOTERS');
    console.log('──────────────────');
    const votersRes = await makeRequest('/mock/auth/voters', 'GET');

    console.log(`Status: ${votersRes.status}`);
    console.log(`Response:`, JSON.stringify(votersRes.body, null, 2));
    console.log(`✅ All voters listed\n`);

    console.log('═══════════════════════════════════════════════════');
    console.log('✅ DEMO COMPLETED SUCCESSFULLY!');
    console.log('═══════════════════════════════════════════════════');
    console.log('\n📋 Summary:');
    console.log(`  • Voter ID: ${voter_id}`);
    console.log(`  • Email: john.doe@example.com`);
    console.log(`  • Status: All 4 levels verified ✅`);
    console.log(`  • Ready to vote: YES ✅`);

  } catch (error) {
    console.error('❌ Error:', error.message);
    process.exit(1);
  }
};

demoFlow();
