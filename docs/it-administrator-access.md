# IT Administrator access policy

The active built-in tenant-wide IT Administrator role has read access to all businesses, departments and management modules in its tenant, including partnership units, hidden businesses, financial reports, accounting, expenses and receipts, and sensitive client records. Existing IT administration and business visibility controls remain available. Viewing is not authority to post transactions, approve grants, make settlements, or change operational or financial data; those actions continue to require their existing permissions. Private conversations retain participant privacy for every role, including the Owner.

## Future modules

- Register each new viewing permission in `permission` with `access='read'` for a data-class permission, or `is_read_only=true` for a non-data-class permission. Migration 035 automatically grants these to the built-in IT Administrator and refreshes active users' scopes.
- Use standard tenant-scoped RLS (`sec.has_scope` or `sec.has_perm`) for read endpoints, and explicit write permissions for mutations. Apply `sec.is_it_admin()` to any extra business visibility filters on internal read endpoints; never bypass tenant isolation.
- Add management screens to the common navigation in Layout. Show records to IT and gate action controls separately. Avoid hardcoded role exclusions.
- Include tests asserting tenant-wide IT visibility, denial of unassigned write actions, and ordinary users' existing restrictions.

New businesses are included automatically through the existing scope refresh triggers. Public booking visibility and the Cashier's limited expense workspace are unchanged.
