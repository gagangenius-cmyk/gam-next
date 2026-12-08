import { redirect } from 'next/navigation';

// Employees are managed in one place: the HR Employee Data Sheet (add/edit,
// bulk actions, documents, login OTP, password reset, Excel import).
export default function EmployeesRedirect() {
  redirect('/admin/hr/employee-data-sheet');
}
