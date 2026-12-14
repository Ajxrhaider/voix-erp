/**
 * Profile
 *
 * Top-level routed page rendered inside the authenticated shell.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import React, { useState, useContext, useEffect } from 'react';
import { AppContext } from '../context/AppContext';
import ModuleLayout from '../components/layout/ModuleLayout';
import { useFeedback } from '../components/feedback/FeedbackProvider.jsx';
import { UserCircle, Shield, Key } from 'lucide-react';

export default function Profile() {
  const { user, authFetch, login, token } = useContext(AppContext);
  const { notify } = useFeedback();
  const [profileData, setProfileData] = useState({ fullname: '', email: '', phone: '' });
  const [passData, setPassData] = useState({ currentPassword: '', newPassword: '' });
  const [isSavingProfile, setIsSavingProfile] = useState(false);
  const [isChangingPassword, setIsChangingPassword] = useState(false);

  useEffect(() => {
    if (user) setProfileData({ fullname: user.fullname || '', email: user.email || '', phone: user.phone || '' });
  }, [user]);

  const updateProfile = async (e) => {
    e.preventDefault();
    if (isSavingProfile) return;

    setIsSavingProfile(true);
    try {
      const response = await authFetch('/api/auth/profile', { method: 'PATCH', body: JSON.stringify(profileData) });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || 'Profile could not be updated.');

      const savedProfile = result.user || profileData;
      const normalizedProfile = {
        fullname: savedProfile.fullname || '',
        email: savedProfile.email || '',
        phone: savedProfile.phone || ''
      };
      setProfileData(normalizedProfile);
      // Keep the signed-in identity in sync with the values validated by the server.
      login(token, { ...user, ...normalizedProfile });
      notify(result.message || 'Profile updated successfully.', { type: 'success' });
    } catch (error) {
      notify(error.message || 'Profile could not be updated.', { type: 'error' });
    } finally {
      setIsSavingProfile(false);
    }
  };

  const changePassword = async (e) => {
    e.preventDefault();
    if (isChangingPassword) return;

    setIsChangingPassword(true);
    try {
      const response = await authFetch('/api/auth/change-password', { method: 'POST', body: JSON.stringify(passData) });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || 'Password could not be changed.');

      setPassData({ currentPassword: '', newPassword: '' });
      notify(result.message || 'Password changed successfully.', { type: 'success' });
    } catch (error) {
      notify(error.message || 'Password could not be changed.', { type: 'error' });
    } finally {
      setIsChangingPassword(false);
    }
  };

  return (
    <ModuleLayout
      print
      title="My Account Profile"
      subtitle="Manage your personal details and security credentials"
      icon={<UserCircle className="w-6 h-6" />}
    >
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {/* Profile Details */}
        <div className="bg-white p-6 rounded-xl shadow-sm border border-slate-200">
          <div className="flex items-center gap-2 mb-6 border-b pb-2">
            <Shield className="w-5 h-5 text-emerald-600" />
            <h3 className="font-bold text-lg text-slate-900">Personal Information</h3>
          </div>
          
          <div className="mb-6 bg-slate-50 p-4 rounded-lg border border-slate-200">
            <p className="text-xs font-bold text-slate-500 uppercase mb-2">Assigned Roles</p>
            <div className="flex flex-wrap gap-2">
              {(user?.roles || []).map(r => (
                <span key={r} className="px-2.5 py-1 bg-slate-900 text-white rounded text-xs font-bold">{r}</span>
              ))}
            </div>
          </div>

          <form onSubmit={updateProfile} className="space-y-4" aria-busy={isSavingProfile}>
            <div>
              <label htmlFor="profile-fullname" className="block text-xs font-semibold text-slate-600 mb-1">Full Name</label>
              <input
                id="profile-fullname"
                type="text"
                required
                maxLength={120}
                disabled={isSavingProfile}
                value={profileData.fullname}
                onChange={e => setProfileData({ ...profileData, fullname: e.target.value })}
                className="w-full border p-2.5 rounded-lg text-sm bg-slate-50 disabled:cursor-wait disabled:opacity-60"
              />
            </div>
            <div>
              <label htmlFor="profile-email" className="block text-xs font-semibold text-slate-600 mb-1">Email Address</label>
              <input
                id="profile-email"
                type="email"
                maxLength={254}
                disabled={isSavingProfile}
                value={profileData.email}
                onChange={e => setProfileData({ ...profileData, email: e.target.value })}
                className="w-full border p-2.5 rounded-lg text-sm bg-slate-50 disabled:cursor-wait disabled:opacity-60"
              />
            </div>
            <div>
              <label htmlFor="profile-phone" className="block text-xs font-semibold text-slate-600 mb-1">Phone Number</label>
              <input
                id="profile-phone"
                name="phone"
                type="tel"
                maxLength={40}
                disabled={isSavingProfile}
                value={profileData.phone}
                onChange={e => setProfileData({ ...profileData, phone: e.target.value })}
                className="w-full border p-2.5 rounded-lg text-sm bg-slate-50 disabled:cursor-wait disabled:opacity-60"
              />
            </div>
            <button
              type="submit"
              disabled={isSavingProfile}
              className="bg-emerald-600 text-white px-4 py-2 rounded-lg font-bold text-sm hover:bg-emerald-500 transition w-full disabled:cursor-wait disabled:opacity-60"
            >
              {isSavingProfile ? 'Saving profile…' : 'Update Profile'}
            </button>
          </form>
        </div>

        {/* Change Password */}
        <div className="bg-white p-6 rounded-xl shadow-sm border border-slate-200 h-fit">
          <div className="flex items-center gap-2 mb-6 border-b pb-2">
            <Key className="w-5 h-5 text-amber-600" />
            <h3 className="font-bold text-lg text-slate-900">Change Password</h3>
          </div>
          <form onSubmit={changePassword} className="space-y-4" aria-busy={isChangingPassword}>
            <div>
              <label htmlFor="profile-current-password" className="block text-xs font-semibold text-slate-600 mb-1">Current Password</label>
              <input
                id="profile-current-password"
                name="currentPassword"
                type="password"
                autoComplete="current-password"
                maxLength={1024}
                required
                disabled={isChangingPassword}
                value={passData.currentPassword}
                onChange={e => setPassData({ ...passData, currentPassword: e.target.value })}
                className="w-full border p-2.5 rounded-lg text-sm disabled:cursor-wait disabled:opacity-60"
              />
            </div>
            <div>
              <label htmlFor="profile-new-password" className="block text-xs font-semibold text-slate-600 mb-1">New Password</label>
              <input
                id="profile-new-password"
                name="newPassword"
                type="password"
                autoComplete="new-password"
                minLength={12}
                required
                disabled={isChangingPassword}
                value={passData.newPassword}
                onChange={e => setPassData({ ...passData, newPassword: e.target.value })}
                aria-describedby="profile-new-password-help"
                className="w-full border p-2.5 rounded-lg text-sm disabled:cursor-wait disabled:opacity-60"
              />
              <p id="profile-new-password-help" className="mt-1.5 text-xs leading-5 text-slate-500">
                Use at least 12 characters. Passwords are limited to 72 UTF-8 bytes.
              </p>
            </div>
            <button
              type="submit"
              disabled={isChangingPassword}
              className="bg-slate-900 text-white px-4 py-2 rounded-lg font-bold text-sm hover:bg-slate-800 transition w-full mt-2 disabled:cursor-wait disabled:opacity-60"
            >
              {isChangingPassword ? 'Updating password…' : 'Secure Account'}
            </button>
          </form>
        </div>
      </div>
    </ModuleLayout>
  );
}