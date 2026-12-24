/**
 * MaintenancePage Component
 * Full-screen overlay shown when the site is in maintenance mode
 * Only super_admin can bypass this screen
 */

import React, { useState, useEffect } from 'react';
import { motion } from 'framer-motion';
import { Wrench, RefreshCw, Calendar } from 'lucide-react';
import { useLanguage } from '@/contexts/LanguageContext';
import { useBusiness } from '@/contexts/BusinessContext';
import { getMaintenanceMode, subscribeToMaintenanceMode } from '@/lib/businessStatusService';

const MaintenancePage = () => {
  const { language } = useLanguage();
  const { visualSettings } = useBusiness();
  const [status, setStatus] = useState(null);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    const loadStatus = async () => {
      try {
        const maintenanceStatus = await getMaintenanceMode();
        setStatus(maintenanceStatus);
      } catch (error) {
        console.error('Failed to load maintenance status:', error);
      }
    };

    loadStatus();

    const unsubscribe = subscribeToMaintenanceMode((newStatus) => {
      setStatus(newStatus);
    });

    return () => unsubscribe();
  }, []);

  const handleRefresh = async () => {
    setChecking(true);
    try {
      const maintenanceStatus = await getMaintenanceMode();
      setStatus(maintenanceStatus);
      if (!maintenanceStatus?.is_enabled) {
        window.location.reload();
      }
    } catch (error) {
      console.error('Failed to check status:', error);
    } finally {
      setChecking(false);
    }
  };

  const message = language === 'es'
    ? status?.message_es || 'Estamos realizando mejoras. Volveremos pronto.'
    : status?.message_en || 'We are making improvements. We will be back soon.';

  const logoUrl = visualSettings?.logoUrl || '/placeholder-logo.png';
  const companyName = visualSettings?.companyName || 'PapuEnvíos';
  const primaryColor = visualSettings?.primaryColor || '#3b82f6';

  const formatExpectedEnd = (dateStr) => {
    if (!dateStr) return null;
    try {
      const date = new Date(dateStr);
      return date.toLocaleString(language === 'es' ? 'es-ES' : 'en-US', {
        weekday: 'long',
        month: 'long',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      });
    } catch {
      return null;
    }
  };

  const expectedEnd = formatExpectedEnd(status?.expected_end_at);

  return (
    <div
      className="min-h-screen flex flex-col items-center justify-center p-6"
      style={{ backgroundColor: visualSettings?.pageBgColor || '#f8fafc' }}
    >
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.5 }}
        className="max-w-md w-full text-center"
      >
        {/* Logo */}
        <motion.div
          initial={{ scale: 0.8 }}
          animate={{ scale: 1 }}
          transition={{ delay: 0.2, type: 'spring' }}
          className="mb-8"
        >
          <img
            src={logoUrl}
            alt={companyName}
            className="h-16 w-auto mx-auto"
            onError={(e) => { e.target.style.display = 'none'; }}
          />
        </motion.div>

        {/* Animated Icon */}
        <motion.div
          initial={{ rotate: 0 }}
          animate={{ rotate: 360 }}
          transition={{ duration: 8, repeat: Infinity, ease: 'linear' }}
          className="inline-block mb-6"
        >
          <div
            className="p-4 rounded-full"
            style={{ backgroundColor: `${primaryColor}20` }}
          >
            <Wrench
              className="w-12 h-12"
              style={{ color: primaryColor }}
            />
          </div>
        </motion.div>

        {/* Title */}
        <h1
          className="text-3xl font-bold mb-4"
          style={{ color: primaryColor }}
        >
          {language === 'es' ? 'Sitio en Mantenimiento' : 'Site Under Maintenance'}
        </h1>

        {/* Message */}
        <p className="text-gray-600 text-lg mb-6 leading-relaxed">
          {message}
        </p>

        {/* Expected End Time */}
        {expectedEnd && (
          <div className="mb-8 p-4 bg-blue-50 rounded-xl border border-blue-100">
            <div className="flex items-center justify-center gap-2 text-blue-700">
              <Calendar className="w-5 h-5" />
              <span className="font-medium">
                {language === 'es' ? 'Volveremos:' : 'We\'ll be back:'}
              </span>
            </div>
            <p className="text-blue-800 font-semibold mt-1">{expectedEnd}</p>
          </div>
        )}

        {/* Animated dots */}
        <div className="flex justify-center gap-2 mb-8">
          {[0, 1, 2].map((i) => (
            <motion.div
              key={i}
              className="w-3 h-3 rounded-full"
              style={{ backgroundColor: primaryColor }}
              animate={{
                scale: [1, 1.3, 1],
                opacity: [0.5, 1, 0.5]
              }}
              transition={{
                duration: 1.5,
                delay: i * 0.2,
                repeat: Infinity,
                ease: 'easeInOut'
              }}
            />
          ))}
        </div>

        {/* Check Status Button */}
        <motion.button
          whileHover={{ scale: 1.02 }}
          whileTap={{ scale: 0.98 }}
          onClick={handleRefresh}
          disabled={checking}
          className="inline-flex items-center gap-2 px-6 py-3 rounded-xl text-white font-medium transition-all disabled:opacity-50"
          style={{ backgroundColor: primaryColor }}
        >
          <RefreshCw className={`w-5 h-5 ${checking ? 'animate-spin' : ''}`} />
          {language === 'es' ? 'Verificar estado' : 'Check status'}
        </motion.button>

        {/* Footer */}
        <p className="mt-8 text-sm text-gray-400">
          {language === 'es'
            ? 'Gracias por tu paciencia'
            : 'Thank you for your patience'}
        </p>
      </motion.div>
    </div>
  );
};

export default MaintenancePage;
