
# SubletCampus

**Education • Housing • Community**

SubletCampus is a student-focused housing platform developed to simplify accommodation discovery and roommate matching for university students in Almaty, Kazakhstan.

The platform brings housing discovery, university email authentication, interactive maps, price comparison, and roommate matching together in one accessible digital environment.

Our mission is to make student housing discovery easier, more efficient, and more connected, particularly for international students.

## Live Demo

- **Frontend:** https://sublet-campus-1.onrender.com/
- **Backend:** https://sublet-campus.onrender.com/
- **API Health Check:** https://sublet-campus.onrender.com/api
- **Housing Listings API:** https://sublet-campus.onrender.com/api/listings

## Problem Statement

University students, especially international students, often face challenges when searching for suitable accommodation in Almaty:

- Difficulty finding affordable housing near universities.
- Housing information spread across different platforms.
- Difficulty comparing accommodation options.
- Limited student-focused roommate discovery services.
- Difficulty finding roommates with similar preferences and budgets.

SubletCampus addresses these challenges through a centralized student-focused platform.

## Target Audience

- University students in Almaty.
- International students.
- Students searching for affordable accommodation.
- Students looking for compatible roommates.
- Students planning to relocate closer to their universities.

## Core Features

### 1. University Email Authentication — Completed

- University email authentication powered by Supabase Auth.
- One-time verification codes sent directly to users' emails.
- Access restricted to supported university email domains.
- Account navigation and sign-out functionality.
- University-focused student community.

### 2. Housing Discovery and Search

- Browse accommodation options in Almaty.
- Search by university, property name, or area.
- Filter listings by university and room category.
- Sort accommodation options by price.
- Compare housing options.
- View property details.
- Save and remove favorite housing listings.
- Support for real housing listings and property information.

### 3. Interactive Housing Map

- Integrated interactive 2GIS map.
- Explore accommodation areas around universities.
- Navigate and zoom across Almaty.
- Select property locations.
- Fit the map to available listing coordinates.
- Display property locations when valid coordinates are available.

### 4. Roommate Matching — Completed

SubletCampus provides a roommate matching system that helps students discover potential roommates based on their stated preferences.

Matching criteria include:

- University.
- Preferred location.
- Housing type.
- Monthly budget.
- Move-in date.
- Expected stay duration.
- Lifestyle and everyday habits.
- Personal living preferences.

Additional functionality includes:

- Create and update roommate profiles.
- Control profile discovery visibility.
- Filter potential roommates.
- View preference matching scores.
- View detailed matching score breakdowns.
- Pause roommate discovery.
- Block other users.

### 5. Roommate Connection Requests — Completed

Students can communicate their interest in potential roommates through a connection request system.

- Send connection requests.
- Accept connection requests.
- Decline connection requests.
- Cancel outgoing requests.
- View connection status.
- Exchange university email addresses after mutual acceptance.
- Control profile visibility and privacy.

The system is designed to support student-controlled connections while limiting unnecessary exposure of personal information.

For additional information about matching rules and privacy behavior, see [ROOMMATES.md](ROOMMATES.md).

### 6. Saved Housing Listings

- Save preferred accommodation options.
- Remove saved properties.
- Revisit favorite listings.
- Compare accommodation alternatives.

Saved listings are currently stored in the user's browser.

### 7. Backend and Database

- Node.js and Express backend.
- Supabase database integration.
- Housing listings API.
- Roommate profile management.
- Connection request management.
- Environment-based backend configuration.
- Cloud deployment through Render.

## Technology Stack

| Component | Technology |
|---|---|
| Frontend | HTML, CSS, JavaScript |
| Backend | Node.js, Express.js |
| Database | Supabase / PostgreSQL |
| Authentication | Supabase Auth |
| Interactive Map | 2GIS |
| Hosting and Deployment | Render |
| Version Control | Git |
| Collaboration | GitHub |
| Development Environment | Visual Studio Code |

## System Architecture

The platform consists of four main components:

1. Frontend interface for student interaction.
2. Backend API for application operations.
3. Supabase services for authentication and database management.
4. 2GIS integration for interactive map functionality.

The frontend communicates with the backend and configured Supabase services to support housing discovery, user authentication, roommate profiles, and connection requests.

## Marketing and Promotion

To reach our target audience, we promoted SubletCampus through several digital marketing channels.

### Email Marketing

- Shared the platform through direct email outreach.
- Introduced students to the platform and its main features.
- Encouraged students to explore accommodation and roommate matching options.

### WhatsApp Community Marketing

- Shared SubletCampus in international student WhatsApp groups in Almaty.
- Targeted student communities relevant to housing discovery.
- Introduced the platform directly to potential users.

### LinkedIn Promotion

- Published LinkedIn posts introducing SubletCampus.
- Increased project visibility among students and professional communities.
- Presented the platform's purpose and key features.

### Marketing Strategy

Our marketing strategy focuses on organic, targeted, and cost-effective promotion.

The primary objectives are to:

- Increase awareness of SubletCampus.
- Reach university and international students.
- Encourage student registration and product interaction.
- Collect feedback from potential users.
- Validate demand for a student-focused housing platform.

## User Acquisition and Product Validation

SubletCampus has been promoted to its target audience through email, WhatsApp student communities, and LinkedIn.

Our product validation process focuses on:

- Student registrations.
- Housing discovery activity.
- Roommate profile creation.
- Connection request activity.
- Student feedback.
- User experience evaluation.
- Marketing engagement.
- Identifying opportunities for product improvement.

Quantitative results and user feedback will be documented using actual collected data as the validation process progresses.

## Privacy and User Control

SubletCampus incorporates privacy-focused functionality:

- University email verification.
- User-controlled roommate profile visibility.
- Roommate discovery disabled by default.
- Connection requests requiring mutual acceptance before email sharing.
- Blocking functionality.
- Limited exposure of personal information on roommate discovery cards.
- Environment-based configuration for sensitive credentials.

Roommate matching scores compare stated preferences and do not guarantee compatibility or personal safety.

## Project Progress

| Feature | Status |
|---|---|
| Frontend Development | Completed |
| Backend Development | Completed |
| Supabase Integration | Completed |
| University Email Authentication | Completed |
| Housing Discovery | Completed |
| Search and Filtering | Completed |
| Price Comparison | Completed |
| Interactive 2GIS Map | Integrated |
| Saved Housing Listings | Completed |
| Roommate Profile Creation | Completed |
| Roommate Matching | Completed |
| Roommate Connection Requests | Completed |
| Accept, Decline and Cancel Requests | Completed |
| Cloud Deployment | Completed |
| Email Promotion | Conducted |
| WhatsApp Promotion | Conducted |
| LinkedIn Promotion | Conducted |

## Future Development

Planned improvements include:

- Expand the available housing inventory.
- Improve housing listing verification and moderation.
- Expand property location coverage on the interactive map.
- Introduce profile photos with controlled storage access.
- Implement synchronized saved listings across devices.
- Introduce housing submission functionality.
- Develop reporting and moderation workflows.
- Improve roommate matching based on student feedback.
- Expand product analytics and user engagement measurement.
- Continue improving platform security and performance.

## Running the Project Locally

### Prerequisites

- Node.js and npm
- Visual Studio Code
- Live Server extension
- Supabase project
- Required environment variables

### 1. Clone the repository

```bash
git clone https://github.com/mdihqanpur-wq/sublet-campus.git
cd sublet-campus
```

### 2. Configure the backend

Create a `.env` file inside the `backend` directory.

```env
SUPABASE_URL=your_supabase_project_url
SUPABASE_PUBLISHABLE_KEY=your_supabase_publishable_key
```

Use the correct values from your Supabase project.

Never commit private credentials or secret keys to GitHub.

### 3. Install backend dependencies

```bash
cd backend
npm install
```

### 4. Start the backend

```bash
npm start
```

Check the terminal output for the configured server address.

### 5. Configure the database

Configure the required Supabase database tables and migrations.

Roommate matching requires the following migration:

`004_roommate_matching.sql`

### 6. Run the frontend

- Open the project folder in Visual Studio Code.
- Locate `index.html`.
- Open it using the Live Server extension.
- Ensure that the configured backend and Supabase services are available.

## Team Contributions

### Project Owner

- Project planning and setup.
- Frontend development.
- Backend and database configuration.
- System integration.
- Cloud deployment.
- Project documentation.
- Product testing.

### Collaborator — @suleimanabdulsule-tech

- University email authentication improvements.
- Housing search and sorting enhancements.
- Interactive 2GIS map integration.
- Roommate profile development.
- Roommate matching functionality.
- Connection request implementation.
- Frontend testing and improvements.

## Project Vision

Our vision is to establish SubletCampus as a reliable student-focused housing and roommate discovery platform.

By combining university authentication, accommodation discovery, interactive mapping, and roommate matching, SubletCampus aims to create a more accessible and connected housing experience for university students.

---

**SubletCampus — Connecting Students, Housing, and Communities.**

Developed as part of the IT Startups course at Almaty Management University (ALMAU).
