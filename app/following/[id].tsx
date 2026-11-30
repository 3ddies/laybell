import { useLocalSearchParams } from 'expo-router';
import ConnectionsView from '../../components/ConnectionsView';

// Followers ⇄ Following live in one swipeable view (components/ConnectionsView);
// this route just opens it on the Following tab.
export default function FollowingScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <ConnectionsView userId={id} initialTab="following" />;
}
