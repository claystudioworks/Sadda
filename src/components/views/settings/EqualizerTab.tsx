import React from 'react';

import { createLogger } from '../../../utils/logger';

import { EqualizerPanel } from '../../EqualizerPanel';


const log = createLogger('SettingsEqualizerTab');

export const EqualizerTab: React.FC = () => {


  return (
    <>
          <EqualizerPanel />
    </>
  );
};
