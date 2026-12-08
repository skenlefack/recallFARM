# RecallFarm Privacy Policy

**DRAFT — to be reviewed by a lawyer and by the data protection officer before publication. Do not publish as is.**
Proposed version: `confidentialite-2026-12` (status `brouillon`). The [A VALIDER : ...] tags must be resolved and then removed
(only the marker "A VALIDER" stays in French, for the publication test); the "(T-xx)" references to the record of processing
(T-13 and T-14 are proposed, not yet in the record) may stay or go, as the lawyer prefers. Publication conditions: `docs/legal/README.md`.

---

## 1. In short

- We use your data to run your account, your farm and your reminders. We do not sell it and we do not advertise.
- Your reminders by SMS and e-mail, sharing with a cooperative or a veterinarian, and contributing to disease surveillance:
  **only if you agree**, and you can stop at any time.
- Surveillance statistics are **always grouped** (at least 5 farms): never any data that identifies you.
- Our e-mails go through Postmark, a provider based **in the United States**.
- You can see, correct, export and delete your data, in the app ("My data") or by writing to us.

## 2. Who is responsible for your data

The data controller is [A VALIDER : company name, legal form, registered office address, registration number].

Data protection officer (DPO): [A VALIDER : name or role, dedicated e-mail address, postal address; must also be reachable from
the app (requirement EF-CMP-04)].

## 3. The data we use, why, and for how long

For each use, we say what allows us to do it ("basis"): the **contract** (what is needed to provide the service you asked for),
your **consent** (which you can withdraw), a **legal obligation**, or our **legitimate interest** (a reasonable need, which must
not override your rights). [A VALIDER : does Cameroon's law No. 2024/017 (exact title to be confirmed) on the protection of personal data recognise legitimate
interest as a stand-alone basis? If not, requalify the lines concerned.]

### 3.1 Your account and signing in (T-01)

- **Data**: phone number, e-mail address, name (optional), language, country (deduced from the dialling code), password (kept in
  a form that cannot be read back), dates on which the address and number were confirmed, account status.
- **Why**: create your account, sign you in, send you confirmation links (valid 24 hours) and new-password links (valid 1 hour),
  inform you about your trial, your plan or a planned deletion of your account.
- **Basis**: the contract.
- **Period**: as long as your account exists. After a deletion request: 30 days (during which you can cancel), then your name,
  your number and your address are erased.

If an e-mail address is confirmed by someone other than you, it is removed from your account (you receive a message).

### 3.2 Sign-up and single free trial (T-14, proposed)

- **Data**: your sign-up request (number, address, name, language, consent choices, password in unreadable form); an
  **unreadable fingerprint** of your number and your e-mail address; technical counters linked to your IP address, your number
  and your address to slow down abuse.
- **Why**: create your account, offer the free trial **only once** per person, number and address, and protect the service
  against mass sign-ups.
- **Basis**: the contract ("one trial per person" rule of the terms of use); failing that, our legitimate interest in fighting
  fraud. [A VALIDER : basis chosen by the DPO.]
- **Period**: sign-up request: **24 hours**, even if the account is created. Counters: **24 hours at most**. Fingerprints:
  **24 months** after the later of: end of your trial, deletion of your account. A fingerprint is computed with a secret key
  kept outside the database: without that key, your number cannot be found again. Fingerprints remain after the account is
  deleted, with no readable link to you. [A VALIDER : the 24-month purge does not exist yet (SEC-01-R7); to be delivered before
  publication.]

The fingerprint of your number is created only once that number has been proven (by a code received by SMS): an unproven number
gets none. In the mobile app, an account created by SMS code gets the trial when it is created.

### 3.3 Your farm (T-02)

- **Data**: name and location of the farm (locality, GPS position if you enter it), manager's name, animals and groups, care and
  vaccinations, reminders, log, stock, sales and expenses (including the names of customers and suppliers you enter), notes,
  alert settings and contact details of the on-call person you designate; for a dog, microchip number and photo; if you connect a
  sensor, its readings (temperature, etc.).
- **Why**: keep your farm records, compute your reminders, alert you.
- **Basis**: the contract. [A VALIDER : the current record says "legitimate interest (health surveillance)"; we propose the
  contract, see README, gap E-03.]
- **Period**: as long as your account exists. When the account is deleted, your farms are closed and stripped of what identifies
  a person: farm name replaced, locality, GPS, manager's name, notes, names of customers and suppliers and on-call contact details
  erased. The farm records that remain no longer contain your name or your number. [A VALIDER : the record says "5 years" without
  a starting point; period for these records to be set (Q-RET-01). Today a dog's microchip number and photo, and sensor readings,
  are not erased on deletion and have no retention period (gaps E-15, E-19).]

**Replies by SMS or USSD.** If you confirm a reminder by SMS or USSD code, or report deaths by USSD code, we use your number to find your account
and record the action; the message received is not kept separately. [A VALIDER : check what the operator and our logs keep (gap
E-19).]

**Certificates.** If you hand over a vaccination certificate with a QR code, scanning the code shows the animal's name, the
species, the disease, the date and the validity; the certificate carries only your initials (and a masked microchip number),
never your full name or your number.

If you enter other people's contact details (customer, supplier, on-call person), inform them.

### 3.4 Reminders by SMS and e-mail (T-03)

If you agree (box "Get my reminders by SMS and e-mail"), we send you the vaccine and care reminders planned for your animals. [A VALIDER : box label to be delivered (today "I agree to receive reminders by SMS." on the
website, "Receive SMS" on mobile); sending by e-mail to be delivered (D-14).] They go by e-mail if your address is confirmed; otherwise, or if the e-mail does not get through, by SMS if your plan includes it. The
message contains the name of the disease or care, the animal or group concerned and the due date. We send no SMS to a number that
has not been proven. [A VALIDER : feature to be delivered, NT-01.]

- **Basis**: your consent. You can stop at any time in the app (My data): stopping applies to both SMS and e-mail, from the next
  sending. Reminders stay visible in the app.
- **Period**: see 3.6.

### 3.4 bis WhatsApp messages

The box "Receive reminders by WhatsApp" is offered at sign-up and in the app. If you agree, reminders could be sent to you by
WhatsApp, a Meta service, which would receive your number and the text of the message.

- **Basis**: your consent, which you can withdraw in the app (My data).
- **Period**: message records as in 3.6 (24 months).
- [A VALIDER : no WhatsApp sending exists today; recipient Meta entity, country of processing and transfer safeguards; keep the
  box or remove it before publication (Q-SEC02-06, gap E-12).]

### 3.5 Serious alerts (T-13, proposed)

When an alert rule of your farm detects a serious problem (for example deaths or an abnormal sensor reading), we warn you in the
app, and also by e-mail and SMS, because this is the alert service you use. If you have designated an on-call person, they may
also receive the alert. [A VALIDER : alerts by e-mail to be delivered (D-14).]

- **Basis**: the contract; failing that, our legitimate interest in protecting your animals.
- **You can refuse** these alert e-mails and SMS in Settings; the alert stays visible in the app.
  [A VALIDER : this setting does not exist yet (finding EM-05); this paragraph is published only with it.]

### 3.6 Records of the messages sent

- We keep a record of reminder and alert SMS and e-mails for **24 months**, then erase the number and the text; your e-mail
  address is not copied into it.
- The record of other e-mails (sign-up, sign-in, trial, account notices) is kept for **90 days**, except the notice announcing
  the deletion of a free account: **12 months**. [A VALIDER : 90-day purge and erasure on deletion to be delivered (EM-09).]
- Postmark keeps the content of e-mails for a short period set in our account [A VALIDER : period set (OPS-EM-01); 45 days by
  default at Postmark according to its documentation, to be checked in the account]. If an address is permanently refused by its
  mailbox (bounce), Postmark keeps that address in its suppression list so as not to write to it again.
- If you delete your account, your number and address are removed from these records.
- **Basis**: that of the message concerned (3.1, 3.4 or 3.5); keeping a record lets us answer if a message did not arrive.

### 3.7 Payments (T-04)

- **Data**: paying phone number, amount and currency, plan, payment method, reference and status given by the provider. The
  information asked for a card payment is passed to the provider and **never kept** by RecallFarm. We never know your mobile
  money PIN.
- **Why**: collect payment for your plan, activate it, handle a problem or a refund, keep our accounts.
- **Basis**: the contract, then the legal obligation to keep accounting records.
- **Period**: **10 years** [A VALIDER : applicable legal retention period for accounting records]. If you delete your account,
  the number is replaced by a meaningless identifier; amount, date and reference remain. [A VALIDER : the provider's raw response
  may still contain the number (question Q-RET-01, continued).]

### 3.8 Sharing with an organisation or a veterinarian (T-06)

- **Data**: your farms, your livestock and your indicators, for the farms you choose.
- **Why**: allow your cooperative, your organisation or your veterinarian to follow you.
- **Basis**: your consent, given organisation by organisation. You can withdraw it at any time in the app (My data): access stops
  at once.
- **Period**: as long as the sharing lasts. The phones of people who no longer have access erase your farms at their next
  synchronisation; for this we keep the list of farms they could see, without name or number, until 35 days after their account
  is closed, and at most 5 years after a farm is deleted (T-12). [A VALIDER : provisional period (Q-RET-02).]

### 3.9 Disease surveillance, always grouped (T-05)

If you agree (box "Contribute anonymously to disease surveillance"), your data may count in statistics on animal diseases intended
for veterinary services.

- These statistics are **always grouped**: a cell (area, period, disease) with **fewer than 5 farms** is never shown. No name,
  number or precise location.
- If you withdraw your agreement, your data no longer counts in statistics computed afterwards. [A VALIDER : to be delivered
  with the first computation intended for veterinary services (gap E-04).]
- **Basis**: your consent. **Period** of the grouped statistics: 10 years (they no longer allow you to be identified).
- Today, no statistics are sent to veterinary services yet; sending will only happen after an agreement is signed with the
  service concerned. [A VALIDER : check at publication time.]

The cooperatives you have accepted also see vaccination coverage rates, under the same 5-farm rule.

### 3.10 Exports of your data (T-10)

When you ask for an export, the file is ready within 72 hours at most. It is kept for **7 days**, then erased with its link; it
is erased at once if you delete your account. Basis: your right of access and portability.

### 3.11 Security of the service (T-08, T-09)

- **Log of sensitive actions** (deletions, exports, imports, member changes, support access): identifiers, role, date; **without
  name or number**; kept for **5 years**, to be able to say who did what.
- **Server technical logs**: number and address masked, never a password or a link; kept for **14 days**.
  [A VALIDER : raw logs of the containers and of the web server (IP address, possibly the number in clear) have neither masking
  nor a set period (gap E-16).]
- **Backups**: encrypted copy of the whole database, kept for **35 days**. Deleted data stays in backups until they expire; if we
  ever had to restore a backup, we would first redo all the requested deletions.
- **Basis**: our legitimate interest in protecting the service and your data, and our security obligation.

### 3.12 App usage measurement (T-07)

- **Data**: a few usage events (app opened, synchronisation completed, plan chosen…), linked to your account and to an unreadable
  identifier of your phone.
- **Why**: understand what works and improve the service. **Basis**: our legitimate interest.
- **Period**: **24 months**, and erased if you delete your account.
- [A VALIDER : the record says "anonymised events" whereas they are linked to the account (gap E-01); no app sends any today; a
  way to object must exist before the first measurement.]

### 3.13 Contact request on the website (T-11)

If you ask to be called back by an adviser: name, number, fingerprint of your IP address (against abuse). Basis: your request.
Period: **13 months** [A VALIDER : provisional period (Q-RET-01)].

### 3.14 Proof of your choices

We keep each consent given or withdrawn (date, version of the text shown, means used), to be able to prove your choices. This proof
remains after the account is deleted. [A VALIDER : period (proposal: 5 years after the end of the account, question Q-RET-01,
continued).]

## 4. Who receives your data

- **The RecallFarm team**, only the people who need it, with limited and logged rights.
- **The people you choose**: your cooperative or organisation, your veterinarian, your on-call person.
- **Veterinary services**: never your individual data, only grouped statistics (3.9).
- **Our service providers**, who act on our behalf and only for this service:
  - the host of our servers and backups: [A VALIDER : name and country of the production host (decision D-01); the current test
    environment, with fictitious data, is at Infomaniak in Switzerland];
  - **Postmark**, a service of ActiveCampaign LLC, in the **United States**, for e-mails [A VALIDER : exact contracting entity to
    be read in the Postmark data processing agreement];
  - an SMS operator: [A VALIDER : name MboaSMS or stay generic; country where it processes numbers (Q-SEC01-03)];
  - a payment provider and the mobile money operators: [A VALIDER : name the aggregator (NOKASH) and its country of processing].
- **Authorities**, if the law requires it.

We do not sell your data and do not use it for advertising.

## 5. Data sent outside Cameroon

E-mails (sign-in, address confirmation, reminders, alerts, notices about your trial or your account) go through Postmark, in the
United States. [A VALIDER : reminder and alert e-mails are to be delivered (D-14).] Postmark receives your e-mail address and the text of the message, only to send it; it acts on our behalf under a
data processing agreement. RecallFarm decided this transfer outside Cameroon with these safeguards. Our e-mails never contain your
phone number or your password.

[A VALIDER : (1) reference of the authorisation or of the request to the data protection authority (finding EM-01); (2) Postmark
data processing agreement accepted and archived; (3) mention of any other transfers: host if outside Cameroon, SMS operator,
payment provider.]

## 6. How we protect your data

- Encrypted connections between the app, the website and our servers.
- Password never kept in clear; sign-in links single-use and short-lived.
- On your phone, the app's data is kept in an encrypted database.
- Encrypted backups; server access limited to a few people; sensitive actions logged.
- Messages sent to a number that may have changed owner (deletion notice) contain no data from your account and no link that would
  open your account.
- In case of a data breach that puts you at risk, we inform the authority and the people concerned within the time limits set by
  law. [A VALIDER : legal time limits and authority.]

## 7. Your rights and how to use them

- **See** your data: in the app; or ask for an export.
- **Correct** your data: in the app (profile, records); otherwise write to us. In read-only mode, only your name, language,
  e-mail address and password can be corrected in the app; to correct a farm record, write to the DPO. [A VALIDER : may the
  correction of personal data depend on payment? (Q-SEC02-07, gap E-17).]
- **Get** your data (export): in the app, "My data", "Export my data" (file ready within 72 hours at most, link valid 7 days).
- **Delete** your account: in the app, "My data", "Delete my account": deletion 30 days later, can be cancelled during that time. [A VALIDER : today the request is confirmed by an SMS code, impossible for an account created on the website (number not proven), which cannot sign in to the current app either; confirmation by password and mobile sign-in by password to be delivered (BE-MDP-08, MOB-MDP-01, gap E-11); until then, written request to the DPO.]
- **Withdraw a consent** (reminders, sharing, surveillance): in the app, "My data": immediate effect from then on.
- **Refuse alert e-mails and SMS**: in the app, "Settings" [A VALIDER : setting to be delivered, EM-05].
- **Object** to a use based on our legitimate interest: write to the DPO (section 2).
- **Any other request**, or if you do not have the app: write to the DPO (section 2). [A VALIDER : legal response time.]

Withdrawing a consent does not affect what was done before. In read-only mode, all these rights remain available, except
correcting farm records in the app (see "Correct"). On the
recallfarm.com website, the farmer space does not exist yet: use the app or write to us. For a written request, we may ask you to
prove that the account is yours.

If you think your rights are not respected, you can contact the data protection authority of your country. [A VALIDER : name and
contact details of the competent Cameroonian authority.]

## 8. Minors

RecallFarm is intended for adult farmers. By accepting the terms of use, you state that you are of legal age or act with the
agreement of your legal representative. We ask for no date of birth. [A VALIDER : assumption Q-SEC01-04 and applicable age of
majority.]

## 9. Website and phone: what is stored on your device

- **Farmer pages of the recallfarm.com website** (sign-up, sign-in, forgot password): no advertising cookie and no audience
  measurement tool. When you sign in, your session is kept in memory only: it disappears when you close the tab. A single value is written to the browser storage: the word "site", to bring
  you back to the right page after "Forgot password"; it contains no identifier and no secret. [A VALIDER : check again at
  publication time (Q-WEB-MDP-10); the planned web farmer space may change this.]
- **Website administration console** (reserved to the RecallFarm team and organisation managers): the session is kept in the
  browser storage (localStorage) until sign-out; a payment in progress is also tracked there (masked number; full number only for
  the life of the tab, in sessionStorage). [A VALIDER : to be kept in memory like the farmer pages (gap E-20, ADR-019).]
- **Mobile app**: your data is kept on the phone, in an encrypted database, to work without network. It is erased if you uninstall
  the app. [A VALIDER : Android backup (Google account) is not turned off in the app; turn it off or describe it here (gap E-18).]

## 10. Changes to this policy

Each version has a number; the version in force can always be read in the app and on the website. When a change affects a consent
you gave (for example a new recipient), we ask for your agreement again.

## 11. Contact us

[A VALIDER : DPO e-mail address, postal address, and the app screen where these details appear (EF-CMP-04).]
