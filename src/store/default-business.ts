import { BusinessProfile } from './types';

/** Demo business used until the owner edits the profile in the dashboard. */
export const defaultBusiness: BusinessProfile = {
  name: 'Sri Sai Dental Clinic',
  type: 'dental clinic',
  address: 'Plot 12, Road No. 3, KPHB Colony, Kukatpally, Hyderabad',
  hours: {
    mon: ['10:00', '13:30', '16:30', '20:30'],
    tue: ['10:00', '13:30', '16:30', '20:30'],
    wed: ['10:00', '13:30', '16:30', '20:30'],
    thu: ['10:00', '13:30', '16:30', '20:30'],
    fri: ['10:00', '13:30', '16:30', '20:30'],
    sat: ['10:00', '14:00'],
  },
  slotMinutes: 30,
  services: [
    { name: 'Consultation', durationMin: 30, priceInr: 300 },
    { name: 'Teeth cleaning', durationMin: 30, priceInr: 800 },
    { name: 'Tooth filling', durationMin: 30, priceInr: 1200 },
    { name: 'Root canal (first sitting)', durationMin: 60, priceInr: 4500 },
    { name: 'Braces consultation', durationMin: 30, priceInr: 500 },
  ],
  faqs: [
    { q: 'Do you accept insurance?', a: 'We accept cashless for Star Health and HDFC Ergo. For others we give bills for reimbursement.' },
    { q: 'Is parking available?', a: 'Yes, two-wheeler and car parking is available in front of the clinic.' },
    { q: 'Do you treat children?', a: 'Yes, children above 3 years. Our pediatric dentist is available on Tuesdays and Saturdays.' },
    { q: 'Payment methods?', a: 'Cash, UPI and all cards.' },
    { q: 'Who is the doctor?', a: 'Dr. Lakshmi Prasanna, BDS, MDS, with 12 years of experience.' },
  ],
  languages: ['Telugu', 'Hindi', 'English', 'Tamil'],
  greeting: 'Namaskaram! Sri Sai Dental Clinic. How can I help you?',
  policies: [
    'Never give medical diagnosis or prescribe medicine. Suggest a consultation instead.',
    'For severe pain, swelling, bleeding or an accident, mark it urgent and transfer to the clinic staff.',
    'Cancellation is free up to 2 hours before the appointment.',
  ],
};
