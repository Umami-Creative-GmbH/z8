# Children are separate records, not a dated part of personal details

Every other part of an employee's personal details (bank account, health insurance, home address) is one value with a valid-from history, and an employee has at most one open request for it. Children are the exception: each child is its own record holding only its current values, and a personal details change request adds, corrects or removes exactly one child. An employee may have one open request for each recorded child and any number of open requests to add one.

We chose this because a child has its own identity: correcting a typo in one child's name must neither block registering a newborn sibling nor overwrite them. Keeping the whole list as one dated value would have fitted the existing model, but approving a list a request captured earlier silently erases a child a decider added in the meantime, and "ending" or backdating a list of people means nothing. A child does not change from a date, so the audit trail is its only history.

## Considered Options

- **One dated part whose value is the whole list**, refused on approval when the list changed since the request: the smallest change to the module, but it serialises every change to any child behind one open request.
- **Separate records with a valid-from history per child**: adds dates no reader needs, since absences read a child's date of birth, not a timeline.
