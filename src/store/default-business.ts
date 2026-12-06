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
  // Invented demo content.
  knowledge: [
    {
      title: 'Root canal aftercare',
      text: 'Your lips and tongue may stay numb for a few hours, so do not eat until the numbness has gone. Chew on the other side until the final filling or crown is fitted. Mild soreness for two to three days is normal. Brush and floss gently as usual. Take only the medicines the dentist prescribed. Do not skip the next sitting, even if the pain has stopped, because the treatment is not complete yet. Call the clinic if you have swelling, fever, severe pain, a high bite, or if the temporary filling falls out.',
    },
    {
      title: 'Teeth cleaning aftercare',
      text: 'Mild sensitivity to hot and cold and slightly tender gums are common for one or two days after a cleaning. Gums may bleed a little when you brush on the first day. Use a soft brush and rinse with warm salt water two or three times a day. For 24 hours, avoid tobacco and strongly coloured food and drink such as tea, coffee and turmeric-rich curries, because freshly polished teeth stain more easily. Call the clinic if bleeding or sensitivity lasts more than three days. We suggest a cleaning every six months.',
    },
    {
      title: 'Accepted insurance and cashless process',
      text: 'We offer cashless treatment with Star Health and HDFC Ergo. Bring your insurance card or e-card, a government photo ID and your policy number to the first visit. The front desk sends a pre-authorisation request to the insurer, which usually takes one to two working days. Cover depends on your policy, and routine cleaning and cosmetic work are often not included. With any other insurer, you pay at the clinic and we give you an itemised bill and a treatment summary so you can claim reimbursement.',
    },
    {
      title: 'Price list and payment methods',
      text: 'Consultation costs ₹300, teeth cleaning ₹800, a tooth filling ₹1,200, the first root canal sitting ₹4,500 and a braces consultation ₹500. Later root canal sittings, crowns, braces treatment and X-rays are charged separately, and the dentist gives a written estimate before starting them. We accept UPI, debit cards, credit cards and cash. Payment is due after each visit. Cancellation is free up to two hours before the appointment. Ask at the front desk for an itemised bill if you need one for reimbursement.',
    },
    {
      title: 'Doctor timings and specialities',
      text: 'Dr. Lakshmi Prasanna, BDS, MDS, is our chief dentist, with 12 years of experience in root canals, fillings and braces assessment. Doctor timings are Monday to Friday from 10:00 am to 1:30 pm and 4:30 pm to 8:30 pm, and Saturday from 10:00 am to 2:00 pm. The clinic is closed on Sunday. Our pediatric dentist for children is available on Tuesdays and Saturdays. Please book ahead, especially for evening slots, which fill up first. Walk-in patients are seen when a slot is free, so there may be a wait.',
    },
    {
      title: 'Parking and directions',
      text: 'We are at Plot 12, Road No. 3, KPHB Colony, Kukatpally, Hyderabad. The nearest metro station is KPHB Colony, and from there the clinic is about five minutes away by auto. If you come by road, turn into Road No. 3 from the main KPHB road and look for the blue Sri Sai Dental Clinic board. Free two-wheeler and car parking is available in front of the clinic. Car space is limited in the evening, so you may need to park in the side lane. The clinic is on the ground floor with step-free entry.',
    },
    {
      title: 'Emergency policy',
      text: 'A dental emergency means severe tooth or jaw pain, swelling of the face or gums, bleeding that does not stop, a knocked-out or broken tooth, or any accident to the mouth. During opening hours, call or message us and the front desk will alert the staff at once, with no booked slot needed. After hours, leave your name and number for an urgent call-back. For heavy bleeding, difficulty breathing or swallowing, or a head injury, go to the nearest hospital emergency department or call 108 immediately. Keep a knocked-out tooth in milk and bring it with you.',
    },
    {
      title: "Children's dental care",
      text: 'We treat kids and children above three years of age. Our pediatric dentist is available on Tuesdays and Saturdays, so please book one of those days. A first visit is a gentle check-up, with no treatment unless it is urgent, so that the child feels comfortable. A parent or guardian must stay during the visit. Common care includes check-ups, cleaning, fillings, fluoride application and advice on brushing and diet. Please tell us beforehand about any allergies, health conditions or medicines. A light meal before the visit helps.',
    },
  ],
};
