// Sample documents for the demo buttons. Dates are generated relative to today so they never go stale.
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.SAMPLES = factory();
})(typeof self !== "undefined" ? self : this, function () {
  const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const FULL = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  function at(today, n) {
    const d = new Date(today + "T00:00:00Z");
    d.setUTCDate(d.getUTCDate() + n);
    return d;
  }
  const short = (d) => `${MON[d.getUTCMonth()]} ${d.getUTCDate()}`;
  const long = (d) => `${FULL[d.getUTCMonth()]} ${d.getUTCDate()}`;
  // Numeric dates follow the reader's chosen order (3/4 = Mar 4 in the US, 3 Apr elsewhere).
  const numeric = (d, dayFirst) => (dayFirst ? `${d.getUTCDate()}/${d.getUTCMonth() + 1}` : `${d.getUTCMonth() + 1}/${d.getUTCDate()}`);

  return [
    {
      id: "syllabus",
      label: "Course syllabus",
      icon: "🎓",
      build: (t) => `CS 2110: Data Structures, Spring Syllabus
Instructor: Prof. Alvarez · Office hours: Tue 2–4 PM, Gates 210

Grading: Problem sets 30%, Midterm 25%, Final project 30%, Quizzes 15%

Week 1 | ${short(at(t, 3))} | Problem Set 1 due at 11:59 PM
Week 2 | ${short(at(t, 10))} | Quiz 1 (in class)
Week 3 | ${short(at(t, 12))} | Problem Set 2 due
Week 4 | ${short(at(t, 19))} | Midterm exam, closed book. No extensions.
Week 6 | ${short(at(t, 26))} | Final project proposal due
Week 9 | ${short(at(t, 47))} | Final project due (code + 4-page report)

Late policy: 10% per day; late penalty applies to everything except the final.`,
    },
    {
      id: "email",
      label: "Messy email thread",
      icon: "✉️",
      build: (t, opts = {}) => `From: Maya Chen
Subject: Re: Re: hackathon logistics + a few deadlines!!

Hey team,

Quick recap since the thread got long. Venue confirmed, thanks Sam! Registration for the hackathon closes ${long(at(t, 5))}, so please register by then or we lose our spots.

Mentors want the project pitch deck by next Friday. Also, the $40 team fee must be paid before ${numeric(at(t, 7), opts.dayFirst)}. Can someone own that?

Sam to book the meeting room for our planning call tomorrow at 4pm.
Don't forget to send your dietary restrictions to Priya.
@jordan please update the README before the demo on ${short(at(t, 14))}.

Thanks!
Maya`,
    },
    {
      id: "job",
      label: "Job posting",
      icon: "💼",
      build: (t) => `Software Engineering Intern, Summer Program
We're looking for curious builders to join our platform team.

Responsibilities: ship features end to end, write tests, review code.
Qualifications: one year of experience with JavaScript or Python; Git.

How to apply: submit your résumé and a short cover letter by ${long(at(t, 9))}. Applications will not be accepted after the deadline.
Online coding assessment link is sent 2 days after you apply. Complete it within a week.
Final-round interviews run ${short(at(t, 30))} through ${short(at(t, 34))}.
Offer decisions by ${long(at(t, 45))}.`,
    },
    {
      id: "meeting",
      label: "Meeting notes",
      icon: "📝",
      build: (t) => `Product sync: weekly notes
Attendees: Priya, Leo, Jordan, Sam

Decisions
- Ship the onboarding redesign behind a flag

Action items
- [ ] Leo to finish the analytics dashboard by Wednesday
- [ ] @priya draft the launch email by ${short(at(t, 6))}
- [ ] Jordan will review the API contract
- [ ] Sam: update the pricing page copy, end of week
- Follow up with legal on the privacy review (urgent)
Next sync: ${short(at(t, 7))} at 10:30 AM`,
    },
  ];
});
